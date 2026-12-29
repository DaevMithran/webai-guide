// The agent loop, one step at a time. Every function here is pure: the state goes in and comes
// out as plain JSON, so the app can keep it wherever it keeps a question in progress (a database
// row, for example) and run each step in a separate request.
//
// A step:
//   1. the model is called with the conversation so far and the tools
//   2. page-tool calls are recorded as actions (applied by the page after the answer is checked)
//   3. compute-tool calls are returned to the app, which runs them and calls advance() again
//   4. a final tool (answer, tour, clarify, outside, handover) ends the question
import {answerTool, outsideTool, handoverTool, clarifyTool, toOpenAiTool} from './tools.js';

const MAX_CALLS_PER_STEP = 2;
const MAX_ACTIONS = 4;

const strings = list => Array.isArray(list) ? [...new Set(list.filter(s => typeof s === 'string'))] : [];
const text = value => typeof value === 'string' ? value.trim() : '';
// A final call as the app sees it. A tour's parts keep only well-formed entries; the app checks them.
function finalOf(call, actions) {
  const args = call.arguments ?? {};
  if (call.name === 'answer') return {kind:'answer', answer:text(args.answer), sources:strings(args.sources), actions};
  if (call.name === 'tour') {
    const parts = (Array.isArray(args.parts) ? args.parts : [])
      .filter(part => part && typeof part.section === 'string')
      .map(part => ({section:part.section, text:text(part.text), sources:strings(part.sources)}));
    return {kind:'tour', parts, actions};
  }
  if (call.name === 'clarify') {
    const question = text(args.question);
    return question ? {kind:'clarify', question} : {kind:'unverified'};
  }
  return {kind:call.name};
}

// tour: a tool from tourTool(), offered as one more way to answer. Leave it out for readers who
// shouldn't get a tour.
export function createAgent({complete, tools, instructions, maxSteps = 3, handover = true, tour = null}) {
  if (typeof complete !== 'function') throw new TypeError('complete must be a function');
  if (tour && (tour.name !== 'tour' || tour.kind !== 'final')) throw new TypeError('tour must come from tourTool()');
  const finals = [answerTool, ...(tour ? [tour] : []), clarifyTool, outsideTool, ...(handover ? [handoverTool] : [])];
  const all = [...tools, ...finals];
  const byName = new Map(all.map(tool => [tool.name, tool]));

  // context: anything the model should know about the page (current view, date, language).
  function start({question, previousQuestion = '', context = {}}) {
    return {
      step:0, pending:[], actions:[], facts:{},
      messages:[
        {role:'system', content:instructions},
        {role:'user', content:JSON.stringify({question, previousQuestion, ...context})},
      ],
    };
  }

  // results: for each pending call, {id, facts:[{id, text, ...}]} or {id, error}.
  async function advance(state, results = []) {
    state = structuredClone(state);
    if (state.pending.length) {
      const got = new Map(results.map(result => [result.id, result]));
      if (state.pending.some(call => !got.has(call.id)) || got.size !== state.pending.length) {
        throw new AgentError('results-mismatch');
      }
      for (const call of state.pending) {
        const result = got.get(call.id);
        const facts = Array.isArray(result.facts) ? result.facts : [];
        for (const fact of facts) state.facts[fact.id] = fact;
        state.messages.push({role:'tool', tool_call_id:call.id,
          content:JSON.stringify(result.error ? {error:result.error} : {facts:facts.map(({id, text}) => ({id, text}))})});
      }
      state.pending = [];
    }
    while (state.step < maxSteps) {
      state.step += 1;
      const last = state.step === maxSteps;
      const offered = last ? finals : all;
      const reply = await complete({messages:state.messages, tools:offered.map(toOpenAiTool), toolChoice:'required'});
      const calls = (reply?.toolCalls ?? []).filter(call => byName.has(call.name) && offered.includes(byName.get(call.name)));
      if (!calls.length) return {state, final:{kind:'unverified'}};
      state.messages.push({role:'assistant', content:'', tool_calls:calls.map(call => ({
        id:call.id, type:'function', function:{name:call.name, arguments:JSON.stringify(call.arguments ?? {})}}))});

      const final = calls.find(call => byName.get(call.name).kind === 'final');
      if (final) return {state, final:finalOf(final, state.actions)};

      const compute = [];
      for (const call of calls) {
        const tool = byName.get(call.name);
        if (tool.kind === 'page') {
          const args = tool.validate ? tool.validate(call.arguments ?? {}) : call.arguments;
          const ok = args && state.actions.length < MAX_ACTIONS;
          if (ok) state.actions.push({name:call.name, args});
          state.messages.push({role:'tool', tool_call_id:call.id,
            content:JSON.stringify(ok ? {ok:true, note:'Shown to the user with your answer.'} : {error:'not-allowed'})});
        } else if (compute.length < MAX_CALLS_PER_STEP) {
          compute.push({id:call.id, name:call.name, arguments:call.arguments ?? {}});
        } else {
          state.messages.push({role:'tool', tool_call_id:call.id, content:JSON.stringify({error:'too-many-calls'})});
        }
      }
      if (compute.length) {
        state.pending = compute;
        return {state, calls:compute};
      }
    }
    return {state, final:{kind:'unverified'}};
  }

  // One more try after an answer or a tour fails the app's checks: the model is told why and may
  // only answer the same way again (or say it is outside).
  async function retry(state, feedback) {
    state = structuredClone(state);
    const last = state.messages.at(-1);
    const call = last?.role === 'assistant' && last.tool_calls?.find(c => c.function.name === 'answer' || c.function.name === 'tour');
    if (!call) return {state, final:{kind:'unverified'}};
    const tool = byName.get(call.function.name);
    state.messages.push({role:'tool', tool_call_id:call.id, content:JSON.stringify({error:feedback})});
    const reply = await complete({messages:state.messages, tools:[tool, outsideTool].map(toOpenAiTool), toolChoice:'required'});
    const again = (reply?.toolCalls ?? []).find(c => c.name === tool.name);
    if (!again) return {state, final:{kind:'unverified'}};
    state.messages.push({role:'assistant', content:'', tool_calls:[{id:again.id, type:'function', function:{name:again.name, arguments:JSON.stringify(again.arguments ?? {})}}]});
    return {state, final:finalOf(again, state.actions)};
  }

  return {start, advance, retry};
}

export class AgentError extends Error {
  constructor(code) { super(code); this.code = code; }
}

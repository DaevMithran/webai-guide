// Tool definitions. A tool is plain data plus, for page tools, a validator; the app runs compute
// tools and the page runs page tools. Nothing here knows what a tool computes.
//
//   kind 'compute'  the app runs it (on its server) and returns facts with IDs
//   kind 'page'     changes what the user sees; collected and applied after the answer is checked
//   kind 'final'    ends the question: answer, tour, clarify, outside or handover

export const defineTool = ({name, description, parameters = {type:'object', properties:{}, additionalProperties:false},
  kind, validate}) => {
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(name)) throw new TypeError(`Bad tool name: ${name}`);
  if (!['compute', 'page', 'final'].includes(kind)) throw new TypeError(`Bad tool kind for ${name}`);
  return Object.freeze({name, description, parameters, kind, ...(validate && {validate})});
};

// The final tools. The answer is a tool call rather than free text, so a strict shape holds
// whether or not the model combines tools with a JSON reply format.
export const answerTool = defineTool({
  name:'answer', kind:'final',
  description:'Give the final answer. Use only facts returned by tools in this conversation, cite their IDs in sources, and write in the requested language.',
  parameters:{
    type:'object', additionalProperties:false, required:['answer', 'sources'],
    properties:{
      answer:{type:'string', description:'The answer to the user, short enough to be spoken.'},
      sources:{type:'array', items:{type:'string'}, description:'IDs of the facts the answer uses.'},
    },
  },
});
export const outsideTool = defineTool({
  name:'outside', kind:'final',
  description:'Use when the question is not about the user\'s chart or this site, or asks for medical, legal or money predictions.',
});
export const clarifyTool = defineTool({
  name:'clarify', kind:'final',
  description:'Ask the user one short question when you need something only they can tell you before you can answer.',
  parameters:{type:'object', additionalProperties:false, required:['question'], properties:{question:{type:'string'}}},
});
export const handoverTool = defineTool({
  name:'handover', kind:'final',
  description:'Use when the question needs something none of your tools can look up.',
});

// A guided tour: the answer in a few parts, each tied to one section of the page, which the page
// shows in turn while that part is read or spoken. The app names its sections; the model can point
// nowhere else. Offer it only to readers who should get one (createAgent's tour option).
export function tourTool({sections, maxParts = 7, description}) {
  if (!Array.isArray(sections) || !sections.length) throw new TypeError('tour needs sections');
  return defineTool({
    name:'tour', kind:'final',
    description:description ?? 'Walk the user through the page section by section, like an astrologer in a session. Use when the user asks to explain the whole thing; for a summary or a narrow question, use answer.',
    parameters:{
      type:'object', additionalProperties:false, required:['parts'],
      properties:{
        parts:{type:'array', minItems:2, maxItems:maxParts, description:'In the order to show them. Skip sections with nothing worth saying.',
          items:{type:'object', additionalProperties:false, required:['section', 'text', 'sources'],
            properties:{
              section:{type:'string', enum:[...sections]},
              text:{type:'string', description:'Two or three short spoken sentences about this section only.'},
              sources:{type:'array', items:{type:'string'}, description:'IDs of the facts this part uses.'},
            }}},
      },
    },
  });
}

// The shape a chat-completions API expects.
export const toOpenAiTool = tool => ({type:'function', function:{name:tool.name, description:tool.description, parameters:tool.parameters}});

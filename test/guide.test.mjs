// webai-guide: the loop, the answer checker, the page actions, and the rule that the package imports
// nothing outside its own folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAgent, defineTool, checkAnswer, checkTour, tourTool} from '../src/index.js';
import '../src/page.js';


test('Nothing in webai-guide/ imports anything outside webai-guide/', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
  for (const file of readdirSync(dir)) {
    const code = readFileSync(join(dir, file), 'utf8');
    for (const [, spec] of code.matchAll(/(?:import|export)[^'"]*from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g)) {
      assert.ok(spec.startsWith('./'), `${file} imports ${spec}`);
    }
    assert.doesNotMatch(code, /require\(|process\.env|globalThis\.fetch\b/, `${file} reaches outside webai-guide/`);
  }
});

const getFacts = defineTool({name:'get_facts', kind:'compute', description:'Facts.',
  parameters:{type:'object', properties:{topic:{type:'string'}}}});
const show = defineTool({name:'show', kind:'page', description:'Show a page.',
  parameters:{type:'object', properties:{view:{type:'string'}}}, validate:({view}) => view === 'a' || view === 'b' ? {view} : null});
const scripted = replies => {
  const calls = [];
  return {calls, complete:async args => { calls.push(args); return replies.shift(); }};
};
const call = (id, name, args = {}) => ({id, name, arguments:args});

test('The loop returns compute calls, records page actions, and ends with a cited answer', async () => {
  const model = scripted([
    {toolCalls:[call('1', 'get_facts', {topic:'x'}), call('2', 'show', {view:'a'}), call('3', 'show', {view:'evil'})]},
    {toolCalls:[call('4', 'answer', {answer:'Fact one holds.', sources:['f1']})]},
  ]);
  const agent = createAgent({complete:model.complete, tools:[getFacts, show], instructions:'Be brief.'});
  let step = await agent.advance(agent.start({question:'q?'}));
  assert.deepEqual(step.calls, [{id:'1', name:'get_facts', arguments:{topic:'x'}}]);
  assert.deepEqual(step.state.actions, [{name:'show', args:{view:'a'}}]);
  assert.equal(model.calls[0].toolChoice, 'required');
  await assert.rejects(agent.advance(step.state, [{id:'9', facts:[]}]), /results-mismatch/);
  step = await agent.advance(JSON.parse(JSON.stringify(step.state)), [{id:'1', facts:[{id:'f1', text:'Fact one.'}]}]);
  assert.deepEqual(step.final, {kind:'answer', answer:'Fact one holds.', sources:['f1'], actions:[{name:'show', args:{view:'a'}}]});
  assert.equal(step.state.facts.f1.text, 'Fact one.');
});

test('The last step offers only the final tools, and the loop stops at the step cap', async () => {
  const model = scripted([
    {toolCalls:[call('1', 'show', {view:'a'})]},
    {toolCalls:[call('2', 'show', {view:'b'})]},
    {toolCalls:[call('3', 'get_facts')]},
  ]);
  const agent = createAgent({complete:model.complete, tools:[getFacts, show], instructions:'', maxSteps:3});
  const step = await agent.advance(agent.start({question:'q'}));
  assert.deepEqual(model.calls[2].tools.map(t => t.function.name), ['answer', 'clarify', 'outside', 'handover']);
  assert.deepEqual(step.final, {kind:'unverified'});
});

test('Outside and handover end the question', async () => {
  for (const kind of ['outside', 'handover']) {
    const agent = createAgent({complete:scripted([{toolCalls:[call('1', kind)]}]).complete, tools:[getFacts], instructions:''});
    assert.equal((await agent.advance(agent.start({question:'q'}))).final.kind, kind);
  }
});

const facts = {
  v:{id:'v', text:'Career in June 2027 reads Balanced on the period meter.', names:[], verdict:'Balanced'},
  d:{id:'d', text:'In June 2027 the Mercury dasha runs with the Ketu bhukti, until 18 August 2027.', names:['Me', 'Ke']},
};
const names = [{id:'Me', words:['Mercury', 'Budhan', 'புதன்']}, {id:'Ke', words:['Ketu', 'கேது']}, {id:'Sa', words:['Saturn', 'Sani', 'சனி']}];
const bands = [{id:'Balanced', words:['Balanced', 'சமநிலை']}, {id:'Leans supportive', words:['Leans supportive']}, {id:'Supportive', words:['Supportive', 'சாதகம்']}];
const check = (answer, sources = ['v', 'd'], extra = {}) => checkAnswer({answer, sources, facts, language:'en', names, bands,
  scripts:{ta:/[\u0B80-\u0BFF]/u}, ...extra}).reason ?? 'ok';

test('The checker refuses unknown sources, new numbers, new planets and a verdict that differs from the meter', () => {
  assert.equal(check('Budhan dasha with Ketu bhukti until 18 August.'), 'ok');
  assert.equal(check('Fine.', []), 'no-sources');
  assert.equal(check('Fine.', ['nope']), 'unknown-source');
  assert.equal(check('Things improve on 3 June.'), 'new-number');
  assert.equal(check('Sani weighs on you.'), 'new-name');
  assert.equal(check('A supportive month for work.'), 'verdict');
  assert.equal(check('It is balanced, with Ketu asking for patience.'), 'ok');
  assert.equal(check('It leans supportive overall.'), 'verdict');
  assert.equal(check('June 2027 is about patience.', ['v'], {allowedNumbers:[]}), 'ok');
  assert.equal(check('Plain English.', ['v'], {language:'ta'}), 'language');
  assert.equal(check('கேது புத்தி பொறுமை தரும்.', ['v', 'd'], {language:'ta'}), 'ok');
  assert.equal(check('சனி கவனம்.', ['v', 'd'], {language:'ta'}), 'new-name');
  assert.equal(check('word '.repeat(130)), 'too-long');
});

test('Page actions run only registered actions, and only while the page is current', () => {
  const done = [];
  const page = globalThis.GuidePage.createPageActions({open:args => done.push(['open', args.view]), set_date:args => done.push(['date', args.date])});
  assert.deepEqual(page.apply([{name:'open', args:{view:'period'}}, {name:'erase', args:{}}, {name:'set_date', args:{date:'2027-06-01'}}]), ['open', 'set_date']);
  assert.deepEqual(done, [['open', 'period'], ['date', '2027-06-01']]);
  assert.deepEqual(page.apply([{name:'open', args:{view:'x'}}], {isCurrent:() => false}), []);
});

test('A tour is offered only when the app passes one, and comes back part by part', async () => {
  const tour = tourTool({sections:['top', 'middle', 'end']});
  const without = scripted([{toolCalls:[call('1', 'answer', {answer:'x', sources:['f']})]}]);
  await createAgent({complete:without.complete, tools:[getFacts], instructions:'.'}).advance(createAgent({complete:without.complete, tools:[], instructions:'.'}).start({question:'q'}));
  assert.ok(!without.calls[0].tools.some(t => t.function.name === 'tour'));

  const model = scripted([
    {toolCalls:[call('1', 'get_facts', {})]},
    {toolCalls:[call('2', 'tour', {parts:[{section:'top', text:' First. ', sources:['a', 'a']}, {section:'end', text:'Last.', sources:['b']}, 'junk']})]},
    {toolCalls:[call('3', 'tour', {parts:[{section:'top', text:'Again.', sources:['a']}, {section:'middle', text:'More.', sources:['b']}]})]},
  ]);
  const agent = createAgent({complete:model.complete, tools:[getFacts], instructions:'.', tour});
  let step = await agent.advance(agent.start({question:'Explain it all'}));
  assert.ok(model.calls[0].tools.some(t => t.function.name === 'tour'));
  step = await agent.advance(step.state, [{id:'1', facts:[{id:'a', text:'A.'}, {id:'b', text:'B.'}]}]);
  assert.deepEqual(step.final, {kind:'tour', actions:[], parts:[{section:'top', text:'First.', sources:['a']}, {section:'end', text:'Last.', sources:['b']}]});
  const again = await agent.retry(step.state, 'Use the middle section.');
  assert.deepEqual(model.calls[2].tools.map(t => t.function.name), ['tour', 'outside'], 'a retried tour may only be a tour');
  assert.equal(again.final.parts[1].section, 'middle');
  assert.throws(() => createAgent({complete:model.complete, tools:[], instructions:'.', tour:getFacts}));
});

test('checkTour checks each part, its section, and that it cites a fact shown there', () => {
  const facts = {a:{id:'a', text:'Rajju agrees.', section:'stars'}, b:{id:'b', text:'Both 7th lords are strong in 2 charts.', section:'seventh'}};
  const sections = ['stars', 'seventh', 'timing'];
  const sectionOf = fact => fact?.section;
  const good = [{section:'stars', text:'Rajju agrees.', sources:['a']}, {section:'seventh', text:'Both 7th lords are strong.', sources:['b']}];
  assert.deepEqual(checkTour({parts:good, facts, sections, sectionOf}), {ok:true});
  assert.equal(checkTour({parts:good.slice(0, 1), facts, sections}).reason, 'too-few-parts');
  assert.equal(checkTour({parts:[good[0], good[0]], facts, sections}).reason, 'repeated-section');
  assert.equal(checkTour({parts:[good[0], {...good[1], section:'nowhere'}], facts, sections}).reason, 'unknown-section');
  assert.deepEqual(checkTour({parts:[good[0], {...good[1], section:'timing'}], facts, sections, sectionOf}), {ok:false, reason:'wrong-section', part:1});
  assert.deepEqual(checkTour({parts:[good[0], {...good[1], text:'Married in 2029.'}], facts, sections}), {ok:false, reason:'new-number', part:1});
  assert.equal(checkTour({parts:[good[0], {...good[1], text:'word '.repeat(61)}], facts, sections}).reason, 'too-long');
});

test('The page tour shows each section, waits for Next without audio, and follows audio when it plays', async () => {
  const shown = [], drawn = [];
  let ended = 0, speaking = null;
  const tour = globalThis.GuidePage.createTour({
    show:section => shown.push(section),
    onPart:(part, index, total) => drawn.push(`${index + 1}/${total}`),
    onEnd:() => { ended += 1; },
    speak:() => speaking,
  });
  const parts = [{section:'a', text:'1'}, {section:'b', text:'2'}, {section:'c', text:'3'}];
  tour.play(parts);
  assert.deepEqual(shown, ['a']);
  tour.next(); tour.back(); tour.next(); tour.next();
  assert.deepEqual(shown, ['a', 'b', 'a', 'b', 'c']);
  tour.next();
  assert.equal(ended, 1);
  assert.equal(tour.index, -1);

  shown.length = 0;
  let done;
  speaking = new Promise(resolve => { done = resolve; });
  tour.play(parts);
  speaking = null;
  done(); await new Promise(r => setTimeout(r));
  assert.deepEqual(shown, ['a', 'b'], 'moves on when the part finishes playing');
  tour.stop(); tour.next();
  assert.deepEqual(shown, ['a', 'b'], 'nothing moves after stop');
});

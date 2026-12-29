// Browser side. A classic script, so a page can load it with a plain <script src>; it adds
// GuidePage to the page.
//
// createPageActions: applies a checked answer's page actions. The app registers what each action
// does; an action the app didn't register, or one for a page that has moved on, is skipped.
//
// createTour: plays a checked tour part by part. For each part it calls show(section) so the page
// moves there, then speak(part, index): when that returns a promise (audio playing), the tour moves
// on when it settles; otherwise it waits for next(). The page draws the controls from onPart.
(function (root) {
  function createPageActions(registry) {
    return {
      apply(actions, options) {
        const isCurrent = (options && options.isCurrent) || (() => true);
        if (!isCurrent()) return [];
        const applied = [];
        for (const action of actions || []) {
          const run = action && registry[action.name];
          if (typeof run !== 'function') continue;
          try { run(action.args || {}); applied.push(action.name); } catch (e) {}
        }
        return applied;
      },
    };
  }

  function createTour(hooks) {
    const show = hooks.show, speak = hooks.speak || (() => undefined);
    const onPart = hooks.onPart || (() => {}), onEnd = hooks.onEnd || (() => {});
    let parts = [], index = -1, run = 0;
    const isCurrent = hooks.isCurrent || (() => true);

    function go(to) {
      if (!isCurrent()) { stop(); return; }
      if (to < 0 || to >= parts.length) { finish(); return; }
      index = to;
      const mine = ++run, part = parts[index];
      try { show(part.section, part, index); } catch (e) {}
      onPart(part, index, parts.length);
      let spoken;
      try { spoken = speak(part, index); } catch (e) {}
      if (spoken && typeof spoken.then === 'function') {
        spoken.then(() => { if (mine === run) go(index + 1); }, () => {});
      }
    }
    function finish() { const was = index >= 0; index = -1; run += 1; if (was) onEnd(); }
    function stop() { index = -1; run += 1; }

    return {
      play(list) { parts = (list || []).slice(); go(0); },
      next() { if (index >= 0) go(index + 1); },
      back() { if (index > 0) go(index - 1); },
      stop,
      get index() { return index; },
      get length() { return parts.length; },
    };
  }

  root.GuidePage = {createPageActions, createTour};
})(typeof globalThis !== 'undefined' ? globalThis : this);

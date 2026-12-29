// Sarvam chat completions with tool calling. Returns {toolCalls:[{id, name, arguments}], content}.
// Arguments arrive as a JSON string and are parsed here; a call whose arguments don't parse is dropped.
export function sarvamChat({key, model = 'sarvam-105b-conversations', maxTokens = 700, temperature = 0.2,
  timeoutMs = 15000, fetch: fetchImpl = fetch} = {}) {
  return async ({messages, tools, toolChoice = 'auto'}) => {
    const response = await fetchImpl('https://api.sarvam.ai/v2/chat/completions', {
      method:'POST',
      headers:{'Content-Type':'application/json', 'api-subscription-key':key},
      signal:AbortSignal.timeout(timeoutMs),
      body:JSON.stringify({model, messages, tools, tool_choice:toolChoice, max_tokens:maxTokens, temperature}),
    });
    if (!response.ok) throw new Error(`Sarvam chat failed: ${response.status} ${(await response.text().catch(() => '')).slice(0, 400)}`);
    const data = await response.json();
    const message = data?.choices?.[0]?.message ?? {};
    const toolCalls = [];
    for (const call of message.tool_calls ?? []) {
      try {
        const args = call?.function?.arguments;
        toolCalls.push({id:String(call.id), name:String(call.function.name),
          arguments:typeof args === 'string' ? JSON.parse(args || '{}') : (args ?? {})});
      } catch {}
    }
    return {toolCalls, content:typeof message.content === 'string' ? message.content : ''};
  };
}

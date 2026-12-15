export type AiProviderName = 'gemini' | 'openrouter' | 'ollama';

export interface LlmConfig {
  provider: AiProviderName;
  model: string;
  geminiApiKey?: string;
  openrouterApiKey?: string;
  ollamaBaseUrl: string;
  timeoutMs: number;
}

export interface LlmResponse {
  text: string;
  providerUsed: AiProviderName | 'quant-fallback';
  modelUsed: string;
  usedFallback: boolean;
}

export function loadLlmConfigFromEnv(): LlmConfig {
  const rawProvider = (process.env.AI_PROVIDER ?? 'gemini').toLowerCase();
  const provider: AiProviderName =
    rawProvider === 'openrouter' || rawProvider === 'ollama' ? rawProvider : 'gemini';

  return {
    provider,
    model: process.env.AI_MODEL ?? 'gemini-2.5-flash',
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
    openrouterApiKey: process.env.OPENROUTER_API_KEY?.trim() || undefined,
    ollamaBaseUrl: (process.env.OLLAMA_BASE_URL ?? 'http://host.docker.internal:11434').replace(
      /\/$/,
      ''
    ),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS ?? 25000)
  };
}

export class LlmRouter {
  constructor(private readonly config: LlmConfig) {}

  async generate(params: {
    systemPrompt: string;
    userPrompt: string;
    fallback: () => string;
  }): Promise<LlmResponse> {
    try {
      const text = await this.callConfiguredProvider(params.systemPrompt, params.userPrompt);
      if (text && text.trim().length > 0) {
        return {
          text: text.trim(),
          providerUsed: this.config.provider,
          modelUsed: this.config.model,
          usedFallback: false
        };
      }
    } catch (err) {
      console.warn('[ai-copilot] LLM provider failed, using quant fallback:', (err as Error).message);
    }

    return {
      text: params.fallback(),
      providerUsed: 'quant-fallback',
      modelUsed: 'deterministic-quant-v1',
      usedFallback: true
    };
  }

  private async callConfiguredProvider(systemPrompt: string, userPrompt: string): Promise<string> {
    const signal = AbortSignal.timeout(this.config.timeoutMs);

    if (this.config.provider === 'gemini') {
      if (!this.config.geminiApiKey) throw new Error('GEMINI_API_KEY missing');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        this.config.model
      )}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.config.geminiApiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.25, maxOutputTokens: 900 }
        })
      });
      if (!res.ok) throw new Error(`Gemini error ${res.status}`);
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    if (this.config.provider === 'openrouter') {
      if (!this.config.openrouterApiKey) throw new Error('OPENROUTER_API_KEY missing');
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.openrouterApiKey}`
        },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0.25,
          max_tokens: 900,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        })
      });
      if (!res.ok) throw new Error(`OpenRouter error ${res.status}`);
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return data.choices?.[0]?.message?.content ?? '';
    }

    // Ollama local endpoint
    const res = await fetch(`${this.config.ollamaBaseUrl}/api/chat`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        stream: false,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      })
    });
    if (!res.ok) throw new Error(`Ollama error ${res.status}`);
    const data = (await res.json()) as { message?: { content?: string } };
    return data.message?.content ?? '';
  }
}

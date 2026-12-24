// The running figures of one request: what the model is doing and about how much it has produced so far.
import { OutputMeter } from '../costs/output-meter.ts';
import { calculateCost } from '../costs/pricing.ts';
import type { StreamHandlers } from '../providers/contract.ts';
import type { Emit, Price, Progress, Usage } from '../types.ts';

export class RequestProgress {
  // The answer received so far, kept in case the request is cut off.
  text = '';
  private readonly emit: Emit;
  private readonly about: { round: number; inputTokens: number; price: Price; assistant: string };
  private observed: Usage = {};
  private phase = 'waiting';
  private readonly meter = new OutputMeter();
  private readonly began = Date.now();
  private lastToken = this.began;
  private lastEvent = this.began;
  private readonly ticker: NodeJS.Timeout;
  constructor(emit: Emit, about: RequestProgress['about']) {
    this.emit = emit;
    this.about = about;
    emit('progress', this.snapshot());
    this.ticker = setInterval(() => emit('progress', this.snapshot()), 1000);
  }
  stop() {
    clearInterval(this.ticker);
  }

  private snapshot(): Progress {
    const {
      observed,
      about: { round, inputTokens, price }
    } = this;
    const now = Date.now();
    const output = Math.max(observed.output_tokens || 0, this.meter.tokens);
    const known = Object.keys(observed).length > 0;
    return {
      round,
      phase: this.phase,
      startedAt: this.began,
      silentMs: now - this.lastToken,
      quietMs: now - this.lastEvent,
      outputTokens: output,
      inputTokens: known
        ? (observed.input_tokens || 0) + (observed.cache_creation_input_tokens || 0) + (observed.cache_read_input_tokens || 0)
        : inputTokens,
      cost: calculateCost({ ...observed, input_tokens: observed.input_tokens ?? inputTokens, output_tokens: output }, price)
    };
  }
  private touch(phase: string) {
    // Not every API reports anything besides the words themselves before the end, so they are a sign of life as well.
    this.lastToken = this.lastEvent = Date.now();
    if (this.phase === phase) return;
    this.phase = phase;
    // Not only with the next tick, or the page would say for a moment that nothing has come yet.
    this.emit('progress', this.snapshot());
  }
  private status(text: string) {
    this.emit('status', { text });
  }

  handlers(): StreamHandlers {
    const { assistant } = this.about;
    return this.meter.watch({
      text: text => {
        if (!this.text) this.status(`${assistant} is responding…`);
        this.text += text;
        this.touch('responding');
        this.emit('text', { text });
      },
      thinking: text => {
        if (this.phase !== 'thinking') this.status(`${assistant} is thinking…`);
        this.touch('thinking');
        if (text) this.emit('thinking', { text });
      },
      thinkingTokens: () => {
        this.touch('thinking');
      },
      webTool: kind => {
        this.touch('searching');
        this.status(kind === 'page' ? `${assistant} is reading a web page…` : `${assistant} is searching the web…`);
      },
      toolCall: name => {
        if (this.phase !== 'tool') this.status(`${assistant} is preparing ${name ? `a ${name} call` : 'a tool call'}…`);
        this.touch('tool');
      },
      usage: usage => {
        this.observed = usage;
        this.lastEvent = Date.now();
      }
    });
  }
}

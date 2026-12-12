import type { GameState, PlayerID } from '../../shared/src';
import { parseNumberWord } from '../../shared/src/textUtils';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

type EvaluateInner = (expr: string) => number | null;

function boundTargetPlayerId(ctx?: OracleIRExecutionContext): string {
  // resolveOracleQuantityForPlayer overwrites selectorContext.targetPlayerId with the
  // "who" of the draw/effect. The ability's own target is preserved as abilityTargetPlayerId.
  return String(
    (ctx as any)?.selectorContext?.abilityTargetPlayerId ||
    ctx?.selectorContext?.targetOpponentId ||
    (ctx as any)?.targetOpponentId ||
    (ctx as any)?.targetPlayerId ||
    ctx?.selectorContext?.targetPlayerId ||
    ''
  ).trim();
}

function damageTakenByPlayerThisTurn(state: GameState, playerId: string): number | null {
  const byPlayer = (state as any)?.damageTakenThisTurnByPlayer;
  if (!byPlayer || typeof byPlayer !== 'object') return null;
  const dealt = Number((byPlayer as Record<string, unknown>)[playerId]);
  if (!Number.isFinite(dealt)) return 0;
  return Math.max(0, dealt);
}

function parseSmallNumberWord(raw: string): number | null {
  const value = parseNumberWord(raw);
  return value === null ? null : Math.max(0, value);
}

export function tryEvaluateModifyPtWhereArithmetic(args: {
  state: GameState;
  controllerId: PlayerID;
  raw: string;
  evaluateInner: EvaluateInner;
  sourceObjectType?: string;
  ctx?: OracleIRExecutionContext;
}): number | null {
  const { state, controllerId, raw, evaluateInner, ctx } = args;

  {
    // "the number of other spells you've cast this turn" (Thunder Salvo): a resolving spell was itself
    // cast this turn, so it is excluded from its own count.
    const m = raw.match(/^x is the number of other (.+? you(?:'ve| have)? cast this turn)$/i);
    if (m) {
      const inner = evaluateInner(`the number of ${String(m[1] || '')}`);
      if (inner === null) return null;
      return Math.max(0, inner - (String(args.sourceObjectType || '') === 'spell' ? 1 : 0));
    }
  }

  {
    const m = raw.match(/^x is the damage dealt to your opponents this turn$/i);
    if (m) {
      const stateAny: any = state as any;
      const byPlayer = stateAny?.damageTakenThisTurnByPlayer;
      if (!byPlayer || typeof byPlayer !== 'object') return null;

      return (state.players || []).reduce((sum: number, p: any) => {
        const id = String((p as any)?.id || '').trim();
        if (!id || id === controllerId) return sum;
        const dealt = Number((byPlayer as Record<string, unknown>)[id]);
        if (!Number.isFinite(dealt)) return sum;
        return sum + Math.max(0, dealt);
      }, 0);
    }
  }

  {
    // Knollspine Dragon / similar: "the damage dealt to target opponent this turn".
    const m = raw.match(
      /^x is the (?:amount of )?damage dealt to (?:a )?((?:target|that) (?:opponent|player)) this turn$/i,
    );
    if (m) {
      const playerId = boundTargetPlayerId(ctx);
      if (!playerId) return null;
      if (/opponent/i.test(String(m[1] || '')) && playerId === String(controllerId)) return null;
      return damageTakenByPlayerThisTurn(state, playerId);
    }
  }

  {
    const m = raw.match(/^x is ((?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)) plus (.+)$/i);
    if (m) {
      const addend = parseSmallNumberWord(String(m[1] || '')) ?? 0;
      const inner = evaluateInner(String(m[2] || ''));
      if (inner === null) return null;
      return inner + addend;
    }
  }

  {
    // "the number of creatures you control plus the number of Foods you control"
    const m = raw.match(/^x is (.+?) plus (the number of .+)$/i);
    if (m) {
      const left = evaluateInner(String(m[1] || ''));
      const right = evaluateInner(String(m[2] || ''));
      if (left !== null && right !== null) return left + right;
    }
  }

  {
    const m = raw.match(/^x is (one|\d+) minus (.+)$/i);
    if (m) {
      const minuend = String(m[1] || '').toLowerCase() === 'one' ? 1 : parseInt(String(m[1] || '0'), 10) || 0;
      const inner = evaluateInner(String(m[2] || ''));
      if (inner === null) return null;
      return minuend - inner;
    }
  }

  {
    const m = raw.match(/^x is (.+) minus (.+)$/i);
    if (m) {
      const minuend = evaluateInner(String(m[1] || ''));
      if (minuend !== null) {
        const subtrahend = evaluateInner(String(m[2] || ''));
        if (subtrahend !== null) return minuend - subtrahend;
      }
    }
  }

  {
    const m = raw.match(/^x is twice (.+)$/i);
    if (m) {
      const inner = evaluateInner(String(m[1] || ''));
      if (inner === null) return null;
      return inner * 2;
    }
  }

  {
    const m = raw.match(/^x is half (?:the|this|that) (.+?)(?:, rounded (up|down))?$/i);
    if (m) {
      const expr = String(m[1] || '').trim();
      let inner = evaluateInner(expr);
      if (inner === null && !/^the\s+/i.test(expr)) {
        inner = evaluateInner(`the ${expr}`);
      }
      if (inner === null) return null;
      const mode = String(m[2] || '').toLowerCase();
      if (mode === 'up') return Math.ceil(inner / 2);
      return Math.floor(inner / 2);
    }
  }

  {
    const m = raw.match(/^x is (.+) minus (one|\d+)$/i);
    if (m) {
      const inner = evaluateInner(String(m[1] || ''));
      if (inner === null) return null;
      const subtrahend = String(m[2] || '').toLowerCase() === 'one' ? 1 : parseInt(String(m[2] || '0'), 10) || 0;
      return inner - subtrahend;
    }
  }

  return null;
}

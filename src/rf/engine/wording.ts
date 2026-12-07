export const BANNED_PHRASES = [
  "stop",
  "reduce",
  "increase",
  "switch",
  "skip",
  "discontinue",
  "cut back",
  "lower your",
  "raise your",
  "safe",
  "safely",
  "nothing to worry about",
  "normal for you",
  "you have",
  "pause",
] as const;

export const PAUSE_EXCEPTION_PHRASE = "confirm with your lab or clinician";

const SIMPLE_PATTERNS: readonly { phrase: (typeof BANNED_PHRASES)[number]; pattern: RegExp }[] = [
  { phrase: "stop", pattern: /\bstop\b/i },
  { phrase: "reduce", pattern: /\breduce\b/i },
  { phrase: "switch", pattern: /\bswitch\b/i },
  { phrase: "skip", pattern: /\bskip\b/i },
  { phrase: "discontinue", pattern: /\bdiscontinue\b/i },
  { phrase: "cut back", pattern: /\bcut\s+back\b/i },
  { phrase: "lower your", pattern: /\blower\s+your\b/i },
  { phrase: "raise your", pattern: /\braise\s+your\b/i },
  { phrase: "safe", pattern: /\bsafe\b/i },
  { phrase: "safely", pattern: /\bsafely\b/i },
  { phrase: "nothing to worry about", pattern: /\bnothing\s+to\s+worry\s+about\b/i },
  { phrase: "normal for you", pattern: /\bnormal\s+for\s+you\b/i },
  { phrase: "you have", pattern: /\byou\s+have\b/i },
];

const NOUN_INCREASE_BEFORE =
  /\b(?:a|an|the|this|that|any|no|small|slight|mild|modest|moderate|large|marked|transient|temporary|gradual|progressive|dose-dependent|false|spurious|apparent|typical|expected)\s+$/i;
const NOUN_INCREASE_AFTER = /^\s+(?:in|of)\b/i;

function hasImperativeIncrease(text: string): boolean {
  const re = /\bincrease\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (!NOUN_INCREASE_BEFORE.test(before) && !NOUN_INCREASE_AFTER.test(after)) {
      return true;
    }
  }
  return false;
}

const PAUSE_EXCEPTION_RE = /\bconfirm\s+with\s+your\s+lab\s+or\s+clinician\b/i;

function hasBannedPause(text: string): boolean {
  const re = /\bpause\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const after = text.slice(match.index + match[0].length);
    if (!PAUSE_EXCEPTION_RE.test(after)) {
      return true;
    }
  }
  return false;
}

export function findBannedWording(text: string): string[] {
  const found: string[] = [];
  for (const { phrase, pattern } of SIMPLE_PATTERNS) {
    if (pattern.test(text)) {
      found.push(phrase);
    }
  }
  if (hasImperativeIncrease(text)) {
    found.push("increase");
  }
  if (hasBannedPause(text)) {
    found.push("pause");
  }
  return found;
}

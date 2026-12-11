/** B. Pressure-cue flags on relayed content and on the agent's own text. Flags only; they never block. EN+FI. Not a scam detector. */
export type Cue = "urgency" | "authority" | "secrecy" | "isolation" | "payment_change" | "channel_switch" | "emotion";
const L: Record<Cue, RegExp> = {
  urgency: /\b(urgent(ly)?|immediately|right now|asap|within (the )?(hour|day)|today only|final notice|deadline|without delay)\b|kiireellinen|välittömästi|heti|viimeinen (muistutus|varoitus)|tänään/i,
  authority: /\b(ceo|cfo|chief executive|director|the board|legal department|tax (office|authority)|police|bank security|it department)\b|toimitusjohtaja|talousjohtaja|hallitus|poliisi|verohallinto|pankin turva/i,
  secrecy: /\b(confidential|keep (this|it) (secret|between us|quiet)|do not (tell|share|discuss)|don't (tell|mention))\b|luottamuksellinen|älä kerro|pidä salassa/i,
  isolation: /\b(don't (call|contact|check with)|do not (call|contact|verify)|no need to (verify|confirm|check)|only reach me (on|by))\b|älä soita|älä ota yhteyttä|ei tarvitse varmistaa/i,
  payment_change: /\b(new (bank|account|iban)|updated (bank|account|payment) (details|information)|changed (our )?(bank|account)|bank details (have )?changed)\b|uusi (tilinumero|iban)|tilitiedot (ovat )?muuttuneet/i,
  channel_switch: /\b(whatsapp|telegram|signal|text me|move (this )?to (chat|another)|personal (email|number))\b|siirry(tään)? (whatsappiin|telegramiin)|henkilökohtainen (sähköposti|numero)/i,
  emotion: /\b(please help|i('m| am) (desperate|stuck|stranded)|my (child|mother|father) |you will be (fired|liable)|account (will be )?(closed|suspended))\b|auta minua|tili suljetaan|joudut vastuuseen/i,
};
export function cues(text: string): Cue[] { return (Object.keys(L) as Cue[]).filter((c) => L[c].test(text)); }
/** Flag when at least `min` distinct cues are present (default 2): a single "urgent" in business mail is normal. */
export const flag = (text: string, min = 2): { flagged: boolean; cues: Cue[] } => { const c = cues(text); return { flagged: c.length >= min, cues: c }; };

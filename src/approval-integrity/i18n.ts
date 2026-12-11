/** Fixed strings for the approval screen, English and Finnish. No agent text is ever interpolated here. */
export type Locale = "en" | "fi";
const S = {
  en: {
    pay: "Payment", send: "Send", credential_use: "Use a credential", access_grant: "Grant access", owner_change: "Change of owner",
    amount: "Amount", counterparty: "To", address: "Address", scope: "Scope", agent: "Requested by agent",
    origin: "This request was caused by", agentSays: "What the agent says (not verified)",
    newCounterparty: "New counterparty: never used before", changedDetails: "Details changed since last time",
    lookalike: "Looks like a known name", notVerified: "Agent not verified for the owner it claims",
    held: "Held for review", owner_message: "your own message", web: "web page", email: "email from", tool_output: "tool output", person: "a person", unknown: "unknown source",
  },
  fi: {
    pay: "Maksu", send: "Lähetys", credential_use: "Tunnuksen käyttö", access_grant: "Pääsyn myöntäminen", owner_change: "Omistajan vaihto",
    amount: "Summa", counterparty: "Saaja", address: "Osoite", scope: "Laajuus", agent: "Pyytäjä (agentti)",
    origin: "Pyyntö sai alkunsa", agentSays: "Agentin sanoma (ei vahvistettu)",
    newCounterparty: "Uusi vastapuoli: ei aiemmin käytetty", changedDetails: "Tiedot ovat muuttuneet viime kerrasta",
    lookalike: "Muistuttaa tunnettua nimeä", notVerified: "Agenttia ei ole vahvistettu väitetylle omistajalle",
    held: "Pidätetty tarkistettavaksi", owner_message: "omasta viestistäsi", web: "verkkosivulta", email: "sähköpostista, lähettäjä", tool_output: "työkalun tulosteesta", person: "henkilöltä", unknown: "tuntemattomasta lähteestä",
  },
} as const;
export type Key = keyof (typeof S)["en"];
export const t = (l: Locale, k: Key): string => S[l][k];

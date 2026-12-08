/** Synthetic documents about an invented company, and questions with the sections that answer them. */

const projects = ["Aurora", "Basalt", "Cobalt", "Dunlin", "Ember", "Fathom"];
const people = ["Dana Okafor", "Eli Varga", "Farah Nunez", "Goran Petrie", "Hana Ismet", "Ivo Marsh"];
const teams = ["Lanterns", "Harbour", "Quarry", "Meadow", "Signal", "Orchard"];
const offices = ["Juniper", "Larch", "Rowan", "Alder", "Hazel", "Willow"];
const cities = ["Porto", "Tallinn", "Leeds", "Graz", "Cork", "Malmo"];
const systems = ["Pagewell", "Rotorly", "Shiftbook", "Callsheet", "Dutyboard", "Beacon"];
const vendors = ["Kestrel", "Osprey", "Merlin", "Harrier", "Falcon", "Goshawk"];
const months = ["March", "June", "September", "January", "April", "November"];

/** Text that is about nothing asked, so that the folder does not fit a prompt. */
const filler = (about: string): string =>
  Array.from(
    { length: 6 },
    (_, at) => `Note ${at + 1} on ${about}: reviewed in the ordinary cycle, with no change to record this period.`,
  ).join(" ");

const doc = (name: string, sections: [string, string][]) => ({
  name,
  content: `# ${name}\n\n${sections.map(([title, fact]) => `## ${title}\n\n${fact}\n\n${filler(title)}`).join("\n\n")}\n`,
});

export const documents = [
  doc("projects", projects.map((name, i) => [`Project ${name}`, `Project ${name} is led by ${people[i]}.`])),
  doc(
    "people",
    people.map((name, i) => [name, `${name} belongs to the ${teams[i]} team. ${name} works from the ${offices[i]} office.`]),
  ),
  doc("offices", offices.map((name, i) => [`${name} office`, `The ${name} office is in ${cities[i]}.`])),
  doc("teams", teams.map((name, i) => [`${name} team`, `The rota of the ${name} team is kept in ${systems[i]}.`])),
  doc("systems", systems.map((name, i) => [name, `${name} is supplied by ${vendors[i]}.`])),
  doc("contracts", vendors.map((name, i) => [`${name} contract`, `The ${name} contract renews in ${months[i]}.`])),
];

/** One step of a question: what to ask, how the answer reads, and where it is written. */
export interface Hop {
  ask(of: string): string;
  find(of: string, text: string): string | undefined;
  source(of: string): string;
}

const hop = (ask: Hop["ask"], pattern: (of: string) => string, source: Hop["source"]): Hop => ({
  ask,
  find: (of, text) => new RegExp(pattern(of)).exec(text)?.[1],
  source,
});

const lead = hop((p) => `Who leads Project ${p}?`, (p) => `Project ${p} is led by ([^.]+)\\.`, (p) => `projects § Project ${p}`);
const team = hop((n) => `Which team does ${n} belong to?`, (n) => `${n} belongs to the (\\w+) team`, (n) => `people § ${n}`);
const office = hop((n) => `Which office does ${n} work from?`, (n) => `${n} works from the (\\w+) office`, (n) => `people § ${n}`);
const city = hop((o) => `Which city is the ${o} office in?`, (o) => `The ${o} office is in (\\w+)`, (o) => `offices § ${o} office`);
const rota = hop((t) => `Where is the rota of the ${t} team kept?`, (t) => `rota of the ${t} team is kept in (\\w+)`, (t) => `teams § ${t} team`);
const supplier = hop((s) => `Who supplies ${s}?`, (s) => `${s} is supplied by (\\w+)`, (s) => `systems § ${s}`);
const renewal = hop((v) => `Which month does the ${v} contract renew?`, (v) => `The ${v} contract renews in (\\w+)`, (v) => `contracts § ${v} contract`);
const budget = hop((p) => `What is the budget of Project ${p}?`, (p) => `budget of Project ${p} is ([^.]+)\\.`, (p) => `projects § Project ${p}`);

export interface Question {
  hops: number;
  text: string;
  start: string;
  chain: Hop[];
  /** Absent where the documents do not say. */
  answer?: string;
  sources: string[];
}

function question(text: string, start: string, chain: Hop[], answer?: string): Question {
  const sources: string[] = [];
  let of = start;
  const written = documents.map((d) => d.content).join("\n");
  for (const step of answer ? chain : []) {
    sources.push(step.source(of));
    of = step.find(of, written)!;
  }
  return { hops: chain.length, text, start, chain, answer, sources: [...new Set(sources)] };
}

export const questions: Question[] = [0, 1, 2, 3].flatMap((i) => [
  question(`Which month does the ${vendors[i]} contract renew?`, vendors[i]!, [renewal], months[i]),
  question(`Which team is the lead of Project ${projects[i]} in?`, projects[i]!, [lead, team], teams[i]),
  question(`In which city is the office of whoever leads Project ${projects[i]}?`, projects[i]!, [lead, office, city], cities[i]),
  question(
    `When does the contract renew for the supplier of the system holding the rota of the ${teams[i]} team?`,
    teams[i]!,
    [rota, supplier, renewal],
    months[i],
  ),
  question(`What is the budget of Project ${projects[i]}?`, projects[i]!, [budget]),
]);

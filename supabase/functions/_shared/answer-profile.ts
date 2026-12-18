// The validated lecture profile contains private evidence for auditing.
// Only pass pedagogical content to the answer model, not identifiers,
// transcript citations, raw evidence, or unknown future metadata.
const string = (value:unknown) => typeof value==="string"?value:"";
const strings = (value:unknown) => Array.isArray(value)?value.filter(v=>typeof v==="string"):[];
export function publicTeachingProfile(value:unknown) {
  const p=(value&&typeof value==="object"?value:{}) as Record<string,unknown>;
  const relations=Array.isArray(p.relations)?p.relations:[];
  return {
    topic:string(p.topic),scope:string(p.scope),core_concepts:strings(p.core_concepts),
    relations:relations.filter(r=>r&&typeof r==="object").map(r=>({
      name:string(r.name),statement:string(r.statement),
      applicability_conditions:strings(r.applicability_conditions),
      use_steps:strings(r.use_steps),cautions:strings(r.cautions),
    })),
    lecture_examples:strings(p.lecture_examples),
    notation_and_graph_conventions:strings(p.notation_and_graph_conventions),
    uncertainties:strings(p.uncertainties),
  };
}

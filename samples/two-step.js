// A two-call workflow (task P21.SS4.SH1.T2): try it with
//   fleetctl workflow run samples/two-step.js --budget 1
// Each agent() call becomes a Task in the standing Workflows Ship and is dispatched. The second call
// is given the first call's result, so it starts only when the first is done.
export const meta = {
  name: "two-step",
  description: "Name three files in the repository, then say which of them is largest",
  phases: [{ title: "Look" }, { title: "Compare" }],
};

phase("Look");
const found = await agent(
  "List three files at the top of this repository. Do not change anything.",
  {
    label: "list files",
    model: "haiku",
    schema: {
      type: "object",
      properties: { files: { type: "array", items: { type: "string" }, minItems: 3, maxItems: 3 } },
      required: ["files"],
    },
  },
);

phase("Compare");
const largest = await agent(
  `Of these files, which is the largest in bytes? ${JSON.stringify(found.files)} Do not change anything.`,
  {
    label: "pick largest",
    model: "haiku",
    schema: {
      type: "object",
      properties: { file: { type: "string" }, bytes: { type: "integer" } },
      required: ["file", "bytes"],
    },
  },
);

log(`budget: ${JSON.stringify(budget())}`);
return { files: found.files, largest };

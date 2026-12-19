export const meta = {
  name: "sample-review",
  description: "Review three areas in parallel, then check each finding, then sum up",
  phases: [{ title: "Review" }, { title: "Verify" }, { title: "Sum up" }],
};

const AREAS = args?.areas ?? ["parser", "storage", "screens"];

phase("Review");
const first = await parallel(
  AREAS.map((area) => () => agent(`review ${area}`, { label: `review:${area}`, class: "claude-code", model: "sonnet" })),
);
log(`reviewed ${first.filter(Boolean).length} of ${AREAS.length}`);

phase("Verify");
const checked = await pipeline(
  AREAS,
  (area) => agent(`find problems in ${area}`, { label: `find:${area}`, model: "haiku" }),
  (found, area) =>
    agent(`check: ${found}`, {
      label: `check:${area}`,
      model: "opus",
      schema: { type: "string", minLength: 1 },
    }),
);

phase("Sum up");
const summary = await agent(`sum up: ${checked.join(" | ")}`, { label: "summary", model: "sonnet" });
const b = budget();
return { summary, calls: b.calls };

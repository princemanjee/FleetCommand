// A page made up for tests that need one reading a whole project: its tasks, agents, decisions and bugs. It is a project tab
// no real page has, which reads all of the project (pagereads.js wholeProject). The real pages keep reading less.
export const WHOLE_PAGE = { kind: "project", tab: "made-up-whole" };

/** The view a test's window stands on: "whole" for the made-up page, or a real page by its kind. */
export const viewOf = (kind: string): { kind: string; tab?: string } =>
  kind === "whole" ? { ...WHOLE_PAGE } : { kind };

// Files imported as text (`import x from "./f.sh" with { type: "text" }`): Bun embeds them in the build.
declare module "*.sh" {
  const text: string;
  export default text;
}
declare module "*.ps1" {
  const text: string;
  export default text;
}

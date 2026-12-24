// The integration tests render the Console's sources, which import their icons as URLs.
declare module "*.svg" {
  const url: string;
  export default url;
}

declare module "*.jpg" {
  const url: string;
  export default url;
}

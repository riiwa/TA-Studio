declare module "*.css";
declare module "*.jpg";
declare module "*.svg" {
  const src: string;
  export default src;
}

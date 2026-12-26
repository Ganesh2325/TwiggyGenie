// Minimal ambient declarations so `tsc` runs without installing @types/node.
declare module "node:*";
declare module "node:assert/strict" { const assert: any; export default assert; }
declare var process: any;
declare var Buffer: any;

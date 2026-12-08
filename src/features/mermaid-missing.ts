/**
 * Stand-in for the `mermaid` package when it isn't installed. Mermaid is an
 * optional extra (`npm run diagrams`); without it, vite.config.ts and
 * tsconfig.json point `import mermaid from 'mermaid'` here, and ```mermaid
 * blocks show as ordinary code.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const missing: any = null;
export default missing;

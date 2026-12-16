// Use the audited DOMPurify dependency instead of Mermaid's prebundled copy.
import mermaid from "mermaid";

Object.assign(globalThis, { mermaid });

export const PANEL_CSS = `
.cm { display: flex; flex-direction: column; height: 100%; gap: 10px; padding: 12px; box-sizing: border-box; }
.cm-head { display: flex; align-items: center; gap: 8px; }
.cm-title { font-weight: 600; font-size: 13px; margin: 0; flex: 1; }
.cm-chip { font-size: 11px; color: var(--oc-muted); font-variant-numeric: tabular-nums; }
.cm-body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 8px; }
.cm-empty { color: var(--oc-muted); font-size: 12px; line-height: 1.5; display: flex; flex-direction: column; gap: 4px; }
.cm-home { flex: 1; min-height: 160px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 24px; text-align: center; color: var(--oc-muted); font-size: 12px; line-height: 1.6; }
.cm-home strong { color: var(--oc-fg); font-size: 13px; font-weight: 600; }
.cm-list { display: flex; flex-direction: column; gap: 2px; }
.cm-row { display: flex; align-items: baseline; gap: 8px; padding: 6px 8px; border-radius: var(--oc-radius, 6px); cursor: pointer; text-align: start; background: none; border: 0; color: inherit; font: inherit; width: 100%; }
.cm-row:hover { background: var(--oc-hover); }
.cm-name { font-family: var(--oc-mono, monospace); font-size: 12px; }
.cm-meta { color: var(--oc-muted); font-size: 11px; margin-inline-start: auto; }
.cm-kind { color: var(--oc-syntax-type, var(--oc-info)); font-size: 11px; }
.cm-error { color: var(--oc-error-text, var(--oc-error)); font-size: 12px; line-height: 1.5; }
.cm-tests { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--oc-muted); }
.cm-select { font: inherit; font-size: 11px; color: inherit; background: var(--oc-bg); border: 1px solid var(--oc-border); border-radius: var(--oc-radius, 6px); padding: 3px 6px; }
.cm-file-row { cursor: default; font-family: var(--oc-mono, monospace); font-size: 12px; overflow-wrap: anywhere; }
.cm-source-wrap { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.cm-source { margin: 0; padding: 8px; border: 1px solid var(--oc-border); border-radius: var(--oc-radius, 6px); background: var(--oc-bg); overflow: auto; max-height: 320px; font-family: var(--oc-mono, monospace); font-size: 11.5px; line-height: 1.5; }
.cm-source-line { display: flex; gap: 10px; white-space: pre; }
.cm-source-number { color: var(--oc-muted); text-align: end; min-width: 3ch; user-select: none; font-variant-numeric: tabular-nums; }
.cm-source-code { color: var(--oc-fg); }
.cm-filters { display: flex; gap: 8px; align-items: flex-end; }
.cm-filters .cm-search { flex: 1; min-width: 0; }
.cm-filters .oc-sdk-select { flex: 0 0 auto; width: 240px; }
.cm-filters .oc-sdk-field-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.cm-toolbar { display: flex; align-items: center; gap: 8px; min-width: 0; }
.cm-toolbar-meta { color: var(--oc-muted); font-family: var(--oc-mono, monospace); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-canvas { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) minmax(0, 1fr); gap: 26px; align-items: start; padding: 4px 0; }
.cm-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.cm-col-head { font-size: 10.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--oc-muted); }
.cm-wires { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.cm-wires path { fill: none; stroke: var(--oc-border); stroke-width: 1.25; }
.cm-node { position: relative; z-index: 1; display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border: 1px solid var(--oc-border); border-radius: var(--oc-radius, 6px); background: var(--oc-bg); color: inherit; font: inherit; text-align: start; cursor: pointer; min-width: 0; box-sizing: border-box; }
button.cm-node:hover { background: var(--oc-hover); }
.cm-node-name { font-family: var(--oc-mono, monospace); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-node-meta { color: var(--oc-muted); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-node.is-center { cursor: default; border-color: var(--oc-primary); background: var(--oc-muted-surface, var(--oc-hover)); }
.cm-node.is-center .cm-node-name { font-size: 13px; font-weight: 600; }
.cm-center-wrap { display: flex; justify-content: center; }
.cm-center-wrap .cm-node { flex: 1; }
.cm-canvas-impact { grid-template-columns: minmax(0, 1fr); gap: 20px; }
.cm-groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
.cm-group { display: flex; flex-direction: column; gap: 4px; padding: 6px; border: 1px solid var(--oc-border); border-radius: var(--oc-radius, 6px); background: var(--oc-bg); min-width: 0; }
.cm-group-head { font-family: var(--oc-mono, monospace); font-size: 10.5px; color: var(--oc-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;

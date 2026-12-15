export type ToolPrereq = 'database' | 'files' | 'model'
export type ToolIcon = 'database' | 'wave' | 'spark' | 'tool'
export type ToolEntry = { id: string; title: string; hint: string; panelKey: string; prereq?: ToolPrereq; icon?: ToolIcon; order?: number }
export type Registry = { entries(): ToolEntry[]; subscribe(listener: () => void): () => void; open(panelKey: string): void }

// Only navigation preferences live here; no account, query result or user data is retained.
export type HomeView = { scroll: number; trend: string }
const views = new Map<string, HomeView>()
let selectedModel = 'all'
let automatic = true
let selectedDays: 7 | 14 | 30 = 7
export const homePreferences = {
  model: () => selectedModel,
  auto: () => automatic,
  days: () => selectedDays,
  range: (value: 7 | 14 | 30) => { selectedDays = value },
  select: (model: string) => { selectedModel = model },
  automatic: (value: boolean) => { automatic = value },
  view: (model: string): HomeView => views.get(model) || { scroll: 0, trend: '' },
  save: (model: string, value: Partial<HomeView>) => { views.set(model, { ...homePreferences.view(model), ...value }) },
}

const sections = new Map<string, { section: 'overview' | 'users' | 'product'; date: string }>()
export const homeSectionPreferences = {
  get: (model: string) => sections.get(model) || { section: 'overview' as const, date: '' },
  save: (model: string, value: Partial<{ section: 'overview' | 'users' | 'product'; date: string }>) => { sections.set(model, { ...homeSectionPreferences.get(model), ...value }) },
}

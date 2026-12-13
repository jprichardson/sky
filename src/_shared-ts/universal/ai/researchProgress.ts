/** A live estimate for one reply. Each parallel batch counts once, and writing the answer is the last step. */
export interface ResearchProgress {
  id: string
  phase: 'researching' | 'wrapping' | 'writing' | 'done'
  completed: number
  estimated: number
  calls: number
}

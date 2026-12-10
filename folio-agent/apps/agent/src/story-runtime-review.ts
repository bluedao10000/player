export type RuntimePhase = (
  stage: string,
  instructions: string,
  role: 'renderer' | 'verifier',
  payload: unknown,
) => Promise<unknown>
export type ReviewIssue = { paragraph: number; criterion: string; reason: string }
export type TrackReview = { pass: boolean; issues: ReviewIssue[] }
export function parseTrackReview(raw: unknown, criteria: string[], length: number): TrackReview {
  const invalid = { pass: false, issues: [{ paragraph: 0, criterion: 'review', reason: '审核回执不完整' }] }
  if (!raw || typeof raw !== 'object' || !('checks' in raw) || !('issues' in raw) || !Array.isArray(raw.issues))
    return invalid
  const checks = raw.checks
  if (!checks || typeof checks !== 'object' || !criteria.every((k) => typeof Reflect.get(checks, k) === 'boolean'))
    return invalid
  const issues: ReviewIssue[] = []
  for (const issue of raw.issues) {
    if (
      !issue ||
      !Number.isInteger(issue.paragraph) ||
      issue.paragraph < 0 ||
      issue.paragraph >= length ||
      !criteria.includes(issue.criterion) ||
      typeof issue.reason !== 'string' ||
      !issue.reason.trim()
    )
      return invalid
    issues.push({ paragraph: issue.paragraph, criterion: issue.criterion, reason: issue.reason })
  }
  if (criteria.some((k) => !Reflect.get(checks, k) && !issues.some((issue) => issue.criterion === k)))
    return invalid
  return { pass: !issues.length && criteria.every((k) => Reflect.get(checks, k)), issues }
}

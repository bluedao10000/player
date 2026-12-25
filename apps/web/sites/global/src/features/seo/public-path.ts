export const publicDetail =
  /^\/(?:work\/[a-z0-9-]+(?:\/(?:chapter|character|scene)\/[a-z0-9-]+)?|story\/[a-z0-9-]+|character\/mio)$/

export function publicLanding(path: string) {
  return path === '/' || /^\/(?:works|characters|stories)$/.test(path) || publicDetail.test(path)
}

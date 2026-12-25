export class EditorError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

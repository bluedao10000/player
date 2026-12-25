import type { ReaderView } from '../i18n/registry'
import { knowledgeView } from '../translations/provenance'
import { notFound } from '@tanstack/react-router'
import {
  getWorld,
  worldCharacter,
  worldChapter,
  worldScene,
  KnowledgeError,
} from '@anime/global-shared/knowledge'

async function read<T>(fn: () => Promise<T>) {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof KnowledgeError && error.status === 404)
      throw notFound()
    throw error
  }
}
type Child = { work: string; slug: string }
export const overview = ({ data, view }: { data: string; view?: ReaderView }) => read(() => getWorld(data, knowledgeView(view)))
export const character = ({ data, view }: { data: Child; view?: ReaderView }) => read(() => worldCharacter(data.work, data.slug, knowledgeView(view)))
export const chapter = ({ data, view }: { data: Child; view?: ReaderView }) => read(() => worldChapter(data.work, data.slug, knowledgeView(view)))
export const scene = ({ data, view }: { data: Child; view?: ReaderView }) => read(() => worldScene(data.work, data.slug, knowledgeView(view)))

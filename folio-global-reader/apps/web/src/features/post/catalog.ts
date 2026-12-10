import { storyImage } from '../../lib/images'
import type { Story } from './editorial-source'
export { catalog, feature, stories, type Story } from './editorial-source'
export const storyUrl = (story: Story) => '/story/' + story.slug
export const artUrl = (story: Story) => storyImage(story.image)

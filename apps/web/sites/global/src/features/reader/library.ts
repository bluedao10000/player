import { chapterFormat } from '../i18n/reader-labels'
import { domesticView } from '../i18n/registry'
import { chapterLabelDetails, discoveryCatalog } from '@anime/global-shared/knowledge'

// The shelf reads public chapter metadata; the guest's list stays on-device.
export const libraryCatalog = async (view = domesticView) => {
  try {
    const { items } = await discoveryCatalog()
    return items.flatMap((w) =>
      w.chapters.map((c) => ({
        href: c.href,
        title: c.title,
        work: w.title,
        edition: w.edition_label,
        label: chapterLabelDetails(w, c, view.localized ? chapterFormat(view.locale) : undefined),
        image: c.image || w.hero_asset_key,
      })),
    )
  } catch (error) {
    console.error(
      'Unable to load published chapters for the guest shelf',
      error,
    )
    return null
  }
}

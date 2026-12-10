import { createContext, useContext, type ReactNode } from 'react'
import { messagesFor } from './catalog'
import { domesticView, type ReaderView } from './registry'

const ReaderContext = createContext(domesticView)
export function ReaderProvider({ view, children }: { view: ReaderView; children: ReactNode }) {
  return <ReaderContext.Provider value={view}>{children}</ReaderContext.Provider>
}
export const useReaderView = () => useContext(ReaderContext)
export const useMessages = () => messagesFor(useReaderView().locale)

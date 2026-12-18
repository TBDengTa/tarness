import { useCallback, useEffect, useState } from 'react'

const FAVORITES_KEY = 'tarness.promptLibrary.favorites.v1'
const RECENT_KEY = 'tarness.promptLibrary.recent.v1'

function readList(key: string, max: number): string[] {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return []
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return value.filter((item): item is string => typeof item === 'string').slice(0, max)
  } catch {
    return []
  }
}

function writeList(key: string, value: readonly string[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage may be unavailable in restricted contexts */
  }
}

export function usePromptLibraryStorage() {
  const [favorites, setFavorites] = useState<readonly string[]>(() => readList(FAVORITES_KEY, 2000))
  const [recentIds, setRecentIds] = useState<readonly string[]>(() => readList(RECENT_KEY, 20))

  useEffect(() => {
    writeList(FAVORITES_KEY, favorites)
  }, [favorites])

  useEffect(() => {
    writeList(RECENT_KEY, recentIds)
  }, [recentIds])

  const toggleFavorite = useCallback((id: string) => {
    setFavorites(current => (current.includes(id) ? current.filter(item => item !== id) : [id, ...current]))
  }, [])

  const markRecent = useCallback((id: string) => {
    setRecentIds(current => [id, ...current.filter(item => item !== id)].slice(0, 20))
  }, [])

  const clearRecent = useCallback(() => setRecentIds([]), [])

  return {
    favoriteIds: favorites,
    favoriteSet: new Set(favorites),
    recentIds,
    toggleFavorite,
    markRecent,
    clearRecent,
  }
}

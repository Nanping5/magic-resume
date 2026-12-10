import * as React from "react"

export const DESKTOP_MEDIA_QUERY = "(min-width: 768px) and (min-height: 500px)"

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const mql = window.matchMedia(DESKTOP_MEDIA_QUERY)
    const onChange = () => {
      setIsMobile(!mql.matches)
    }
    mql.addEventListener("change", onChange)
    window.addEventListener("resize", onChange)
    setIsMobile(!mql.matches)
    return () => {
      mql.removeEventListener("change", onChange)
      window.removeEventListener("resize", onChange)
    }
  }, [])

  return !!isMobile
}

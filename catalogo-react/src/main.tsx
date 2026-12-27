import { StrictMode, useCallback, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import "@fontsource/instrument-serif/latin-400.css"
import "@fontsource/inter/latin-400.css"
import "@fontsource/inter/latin-600.css"
import "@fontsource/inter/latin-800.css"
import "@fontsource/oswald/latin-700.css"
import "./index.css"
import DiscCascadeCarousel, { type DiscCascadeItem } from "@/components/ui/disc-cascade-carousel"

export type CineDisc = DiscCascadeItem & { id: string }
type Options = { onSelect: (item: CineDisc) => void; onChange: (item: CineDisc) => void }

/** Bridge between Cine Local's plain JavaScript panel and the React carousel. */
function mount(root: HTMLElement, options: Options) {
  let items: CineDisc[] = []
  let index = 0
  let revision = 0
  let redraw: () => void = () => {}

  const move = (next: number) => {
    if (!items[next]) return
    index = next
    redraw()
    options.onChange(items[next])
  }

  function Catalogue() {
    const [, setTick] = useState(0)
    const [hovering, setHovering] = useState(false)
    useEffect(() => {
      redraw = () => setTick((t) => t + 1)
      redraw()
    }, [])
    const onIndexChange = useCallback((i: number) => move(i), [])
    if (!items.length) return null
    return (
      <div className="cine-discs w-full" onPointerEnter={() => setHovering(true)} onPointerLeave={() => setHovering(false)}>
        <DiscCascadeCarousel
          key={revision}
          items={items}
          index={index}
          onIndexChange={onIndexChange}
          onSelect={(_, i) => options.onSelect(items[i])}
          brand="CINE LOCAL"
          indexLabel="Catálogo"
          height="var(--discs-height)"
          loop={items.length > 6}
          // Waits while the mouse is over it, so the film never changes under a click.
          autoplay={hovering ? 0 : 3600}
          background="radial-gradient(120% 90% at 50% 40%, var(--raised), var(--bg))"
          color="var(--ink)"
          hint="Arrastra · ← →"
          ariaLabel="Catálogo de películas"
        />
      </div>
    )
  }

  flushSync(() => createRoot(root).render(<StrictMode><Catalogue /></StrictMode>))

  return {
    setItems(next: CineDisc[], preferredId?: string) {
      const keep = items[index]?.id
      items = next
      const at = (id?: string) => items.findIndex((item) => item.id === id)
      index = Math.max(0, at(keep) >= 0 ? at(keep) : at(preferredId))
      revision += 1
      redraw()
      if (items[index]) options.onChange(items[index])
    },
    show(id: string) {
      move(items.findIndex((item) => item.id === id))
    },
    activeId: () => items[index]?.id,
  }
}

declare global {
  interface Window { CineDiscs: typeof mount }
}
window.CineDiscs = mount

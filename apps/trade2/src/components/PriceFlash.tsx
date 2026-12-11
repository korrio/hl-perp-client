import { useEffect, useRef, useState } from 'react'
import { fmtPx } from '../lib/math'

interface PriceFlashProps {
  price: number
  className?: string
  prefix?: string
}

export function PriceFlash({ price, className = '', prefix = '' }: PriceFlashProps) {
  const prevRef = useRef<number>(price)
  const [flash, setFlash] = useState<'up' | 'down' | null>(null)
  const [flashKey, setFlashKey] = useState(0)

  useEffect(() => {
    const prev = prevRef.current
    if (Number.isFinite(price) && Number.isFinite(prev) && price !== prev) {
      setFlash(price > prev ? 'up' : 'down')
      setFlashKey((k) => k + 1)
    }
    if (Number.isFinite(price)) {
      prevRef.current = price
    }
  }, [price])

  const flashClass =
    flash === 'up' ? 'px-flash-up' : flash === 'down' ? 'px-flash-down' : ''

  return (
    <span key={flashKey} className={`tabular-nums ${flashClass} ${className}`}>
      {prefix}
      {fmtPx(price)}
    </span>
  )
}

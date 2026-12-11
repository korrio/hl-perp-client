import React, { useMemo } from 'react'

interface SparklineProps {
  points: { ts: number; price: number }[]
  positive: boolean
  width?: number
  height?: number
}

export const Sparkline = React.memo(function Sparkline({
  points,
  positive,
  width = 140,
  height = 36,
}: SparklineProps) {
  const path = useMemo(() => {
    if (points.length < 2) return ''
    let min = Infinity
    let max = -Infinity
    for (const p of points) {
      if (p.price < min) min = p.price
      if (p.price > max) max = p.price
    }
    const span = max - min || 1
    const pad = 3
    const innerW = width - pad * 2
    const innerH = height - pad * 2

    return points
      .map((p, i) => {
        const x = pad + (i / (points.length - 1)) * innerW
        const y = pad + (1 - (p.price - min) / span) * innerH
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')
  }, [points, width, height])

  const stroke = positive ? '#34d399' : '#fb7185'

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="overflow-visible"
      aria-hidden="true"
    >
      {path ? (
        <path
          d={path}
          fill="none"
          stroke={stroke}
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  )
})

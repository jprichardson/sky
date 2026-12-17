/** The moon's real seas on a disc of radius 100, north up: x, y, half width, half height, turn. */
const SEAS = [
  [-23, -53, 32, 27, -12],
  [27, -47, 19, 17, 0],
  [50, -15, 24, 19, 22],
  [82, -29, 8, 14, 8],
  [76, 13, 12, 20, -12],
  [56, 27, 8, 10, 0],
  [-71, -30, 18, 33, 14],
  [-63, 3, 20, 24, -12],
  [-47, -11, 17, 13, 0],
  [-37, 18, 13, 11, 0],
  [-26, 38, 21, 15, 8],
  [-57, 42, 11, 11, 0],
  [6, -23, 9, 7, 0],
  [2, -84, 42, 5, 0],
]

/** The dark plains of the near side, as plain shapes. `scale` fits them to a disc of another size. */
export function MoonSeas({ scale = 1 }: { scale?: number }) {
  return SEAS.map(([x, y, rx, ry, turn]) => (
    <ellipse
      key={`${x} ${y}`}
      cx={x * scale}
      cy={y * scale}
      rx={rx * scale}
      ry={ry * scale}
      transform={`rotate(${turn} ${x * scale} ${y * scale})`}
    />
  ))
}

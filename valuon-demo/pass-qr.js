// Fixed QR version 3-L, byte mode, mask 0. The pass is 41 ASCII bytes.
function multiply(a, b) {
    let result = 0
    while (b) {
        if (b & 1) result ^= a
        a = (a << 1) ^ (a & 128 ? 0x11d : 0)
        b >>= 1
    }
    return result
}

function encode(text) {
    const bytes = new TextEncoder().encode(text)
    if (bytes.length > 53) throw new RangeError('QR payload too long')
    const binary = value => value.toString(2).padStart(8, '0')
    const bits = '0100' + binary(bytes.length) + Array.from(bytes, binary).join('') + '0000'
    const data = bits.match(/.{8}/g).map(byte => parseInt(byte, 2))
    for (let i = 0; data.length < 55; i++) data.push(i % 2 ? 17 : 236)

    // One Reed–Solomon block with 15 parity bytes.
    let generator = [1]
    let root = 1
    for (let i = 0; i < 15; i++) {
        const next = [...generator, 0]
        generator.forEach((value, j) => next[j + 1] ^= multiply(value, root))
        generator = next
        root = multiply(root, 2)
    }
    const remainder = [...data, ...Array(15).fill(0)]
    data.forEach((_, i) => {
        const factor = remainder[i]
        generator.forEach((value, j) => remainder[i + j] ^= multiply(value, factor))
    })
    return [...data, ...remainder.slice(55)].map(binary).join('') + '0000000'
}

export function drawQR(canvas, text) {
    const size = 29
    const modules = Array.from({length: size}, () => Array(size).fill(null))
    const set = (x, y, value) => {
        if (x >= 0 && y >= 0 && x < size && y < size) modules[y][x] = value
    }
    for (let i = 0; i < size; i++) {
        set(i, 6, i % 2 === 0)
        set(6, i, i % 2 === 0)
    }
    for (const [x, y, radius] of [[3,3,4], [25,3,4], [3,25,4], [22,22,2]]) {
        for (let dx = -radius; dx <= radius; dx++) {
            for (let dy = -radius; dy <= radius; dy++) {
                const distance = Math.max(Math.abs(dx), Math.abs(dy))
                set(x + dx, y + dy, distance !== radius / 2 && distance !== 4)
            }
        }
    }
    for (let i = 0; i < 15; i++) {
        const bit = (0x77c4 >> i) & 1
        if (i < 8) {
            set(8, i < 6 ? i : i + 1, bit)
            set(28 - i, 8, bit)
        } else {
            set(i === 8 ? 7 : 14 - i, 8, bit)
            set(8, 14 + i, bit)
        }
    }
    set(8, 21, true)
    const bits = encode(text)
    let index = 0
    let up = true
    for (let right = 28; right > 0; right -= 2) {
        if (right === 6) right--
        for (let row = 0; row < size; row++) {
            const y = up ? 28 - row : row
            for (const x of [right, right - 1]) {
                if (modules[y][x] === null) set(x, y, (bits[index++] === '1') !== ((x + y) % 2 === 0))
            }
        }
        up = !up
    }
    const scale = 10
    canvas.width = canvas.height = (size + 8) * scale
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#101325'
    modules.forEach((row, y) => row.forEach((dark, x) => {
        if (dark) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale)
    }))
}

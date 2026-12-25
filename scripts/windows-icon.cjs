// Run with Electron: npm run icon:win. No additional image library is needed.
const { app, nativeImage } = require('electron')
const { writeFileSync } = require('node:fs')
const { resolve } = require('node:path')

try {
  const image = nativeImage.createFromPath(resolve('public/abf.png'))
  const { width, height } = image.getSize()
  if (image.isEmpty() || width !== height || width < 256)
    throw Error('public/abf.png must be a square image of at least 256 pixels')
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const images = sizes.map(size => image.resize({ width: size, height: size, quality: 'best' }).toPNG())
  const directory = Buffer.alloc(6 + 16 * sizes.length)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(sizes.length, 4)
  let offset = directory.length
  sizes.forEach((size, index) => {
    const entry = 6 + index * 16
    directory[entry] = size === 256 ? 0 : size
    directory[entry + 1] = size === 256 ? 0 : size
    directory.writeUInt16LE(1, entry + 4)
    directory.writeUInt16LE(32, entry + 6)
    directory.writeUInt32LE(images[index].length, entry + 8)
    directory.writeUInt32LE(offset, entry + 12)
    offset += images[index].length
  })
  writeFileSync(resolve('assets/abf.ico'), Buffer.concat([directory, ...images]))
  console.log('Created assets/abf.ico from public/abf.png (' + sizes.join(', ') + 'px)')
  app.exit(0)
} catch (error) {
  console.error(error)
  app.exit(1)
}

// Texture settings for the city model's photo textures (buildings and ground plan):
//
// - Anisotropic filtering: the ground and facades are mostly seen at a slant, where plain
//   mipmapping blurs them; this keeps them sharp and costs no memory.
// - Free the decoded image once it is on the GPU. three.js otherwise keeps a decoded copy of
//   every texture in page memory for its whole life, which on a phone roughly doubles the
//   memory the model takes, and running out of it is what reloads or crashes the page.
//   (ImageBitmaps only: Safari before 17 decodes to <img> elements, which can't be freed.) The
//   textures are never re-uploaded, so the copy isn't needed again.

export const tuneCityTextures = (object3D, renderer) => {
  const anisotropy = renderer.capabilities.getMaxAnisotropy()
  const seen = new Set()
  object3D.traverse((node) => {
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    for (const material of materials) {
      const texture = material && material.map
      if (!texture || seen.has(texture)) continue
      seen.add(texture)
      texture.anisotropy = anisotropy
      texture.onUpdate = () => {
        const {image} = texture
        if (image && typeof image.close === 'function') image.close()
        texture.onUpdate = null
      }
    }
  })
}

// "Hide products without a photo" (Admin > Appearance > Products, product.hideWithoutImage):
// products with no main photo are left out of the store's product lists, search, flash deals,
// category counts and the sitemap. Their own page still opens from a direct link (shared
// posts, old orders), and carts keep them.
const WITH_PHOTO = { image: { $nin: ["", null] } };

async function hideWithoutPhoto() {
  try {
    // Loaded here rather than at the top, like utils/plugins does, so no require cycle can form
    const { readSettings } = require("../controllers/settingsController");
    return (await readSettings()).product?.hideWithoutImage === true;
  } catch {
    return false; // if the settings cannot be read, show everything rather than an empty store
  }
}

// Extra conditions for a store product query: { image: … } when the option is on, else {}
async function photoFilter() {
  return (await hideWithoutPhoto()) ? WITH_PHOTO : {};
}

module.exports = { photoFilter, hideWithoutPhoto, WITH_PHOTO };

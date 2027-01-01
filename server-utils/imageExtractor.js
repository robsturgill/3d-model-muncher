/**
 * The two sidecar image formats.
 *
 * v1 (`imageVersion` absent): `parsedImages` and `userDefined.images` hold
 * base64 data URLs.
 * v2 (`imageVersion: 2`): they hold file names in .munchie_media/ (see
 * mediaStore.js). An image that could not be decoded stays inline as a data
 * URL, so both kinds of value can appear in one v2 sidecar.
 *
 * Sidecars the app creates or regenerates are v2, with or without images.
 * Older ones become v2 when they are saved with images, or migrated
 * (see migration.js).
 */

const mediaStore = require('./mediaStore');

const { MEDIA_URL_PREFIX, getMediaDir } = mediaStore;

/**
 * Replace every image in `model` with a media file name, writing the files.
 * Accepts data URLs and the /api/media/ URLs a client sends back. Mutates the
 * model and marks it v2 once it refers to any file.
 *
 * @returns {{ extracted: number, invalid: number }} invalid (or unwritable) images are left as they were
 */
function externalizeImages(model, modelsRoot) {
  let extracted = 0;
  let invalid = 0;
  let references = 0;

  // The file name standing for `value`, or null to leave `value` alone
  const toFile = (value) => {
    if (typeof value !== 'string' || !value) return null;
    if (value.startsWith('data:')) {
      const name = mediaStore.storeDataUrl(value, modelsRoot);
      if (name) extracted++;
      else invalid++;
      return name;
    }
    const isReference = value.startsWith(MEDIA_URL_PREFIX) || model.imageVersion === 2;
    return isReference ? mediaStore.toMediaName(value) : null;
  };

  if (Array.isArray(model.parsedImages)) {
    model.parsedImages = model.parsedImages.map((value) => {
      const name = toFile(value);
      if (!name) return value;
      references++;
      return name;
    });
  }

  if (model.userDefined && Array.isArray(model.userDefined.images)) {
    model.userDefined = {
      ...model.userDefined,
      images: model.userDefined.images.map((entry, i) => {
        if (typeof entry === 'string') {
          const name = toFile(entry);
          if (!name) return entry;
          references++;
          return { id: String(i), file: name };
        }
        if (!entry || typeof entry !== 'object') return entry;
        const { data, ...rest } = entry;
        // `data` wins over `file`: a fresh data URL is a replacement picture
        const name = toFile(data);
        if (name) {
          references++;
          return { ...rest, id: rest.id || String(i), file: name };
        }
        if (entry.file) references++;
        return entry;
      }),
    };
  }

  if (references > 0) model.imageVersion = 2;
  return { extracted, invalid };
}

/**
 * Convert a v2 munchie.json model's image references (filenames) to
 * /api/media/ URLs so the frontend can render them without knowing about
 * imageVersion. Returns a new object — does not mutate the input.
 */
function translateV2ToUrls(model) {
  if (!model || model.imageVersion !== 2) return model;

  const translated = { ...model };

  if (Array.isArray(translated.parsedImages)) {
    translated.parsedImages = translated.parsedImages.map(f =>
      typeof f === 'string' && f && !f.startsWith('/') && !f.startsWith('data:')
        ? `/api/media/${encodeURIComponent(f)}`
        : f
    );
  }

  if (translated.userDefined && Array.isArray(translated.userDefined.images)) {
    translated.userDefined = {
      ...translated.userDefined,
      images: translated.userDefined.images.map(entry => {
        if (!entry || typeof entry !== 'object') return entry;
        if (!entry.file) return entry;
        return { ...entry, data: `/api/media/${encodeURIComponent(entry.file)}` };
      }),
    };
  }

  return translated;
}

module.exports = {
  getMediaDir,
  externalizeImages,
  translateV2ToUrls,
};

import Joi from "joi";
import { MEDIA_FILENAME, mediaDigest } from "domain/utils/mediaDigest";

export const mediaFilename = Joi.string().pattern(MEDIA_FILENAME).custom(mediaDigest);

export const filenameScheme = () =>
  Joi.object({
    filename: mediaFilename.required()
  });

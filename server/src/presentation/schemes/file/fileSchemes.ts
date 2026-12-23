import Joi from "joi";
import { MEDIA_FILENAME, mediaDigest } from "domain/utils/mediaDigest";

export const mediaFilename = Joi.string().pattern(MEDIA_FILENAME).custom(mediaDigest);

export const uploadSizeScheme = Joi.object({
  size: Joi.number().integer().positive().strict().required()
}).required();

export const filenameScheme = () =>
  Joi.object({
    filename: mediaFilename.required()
  });

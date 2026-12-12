import Joi from "joi";

import { type GuestLoginDTO } from "domain/types/dto/auth/GuestLoginDTO";
import { nameScheme } from "../user/userSchemes";

export const socketAuthScheme = Joi.object({
  socketId: Joi.string().max(128).required(),
  challenge: Joi.string().hex().length(64).required(),
});

/**
 * Guest username (which becomes the display name) validation:
 * - 1-50 characters
 * - Allows Unicode letters, numbers, spaces
 * - No consecutive whitespaces
 * - Trims leading/trailing whitespace
 */
export const guestLoginScheme = Joi.object<GuestLoginDTO>({
  username: nameScheme.required(),
});

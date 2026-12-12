import { ClientResponse } from "domain/enums/ClientResponse";
import { HttpStatus } from "domain/enums/HttpStatus";
import { ClientError } from "domain/errors/ClientError";

/** A temporary refusal shared by the upload endpoint and the background check. */
export class PackageUploadCheckDeferredError extends ClientError {
  public static readonly retryAfterSeconds = 2;

  constructor(reason: "busy" | "unavailable") {
    super(
      reason === "busy"
        ? ClientResponse.PACKAGE_UPLOAD_CHECK_BUSY
        : ClientResponse.PACKAGE_UPLOAD_CHECK_UNAVAILABLE,
      reason === "busy" ? HttpStatus.TOO_MANY_REQUESTS : HttpStatus.SERVICE_UNAVAILABLE
    );
  }
}

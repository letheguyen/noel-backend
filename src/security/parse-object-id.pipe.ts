import { BadRequestException, Injectable, PipeTransform } from "@nestjs/common";

/** Rejects route ids that are not MongoDB ObjectIds (otherwise a 500). */
@Injectable()
export class ParseObjectIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
      throw new BadRequestException("Invalid id");
    }
    return value;
  }
}

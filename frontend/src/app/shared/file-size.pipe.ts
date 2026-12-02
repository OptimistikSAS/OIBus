import { inject, Pipe, PipeTransform } from '@angular/core';

import { TranslateService } from '@ngx-translate/core';

const ONE_KB = 1024;
const ONE_MB = 1024 * ONE_KB;

interface SizeUnit {
  divisor: number;
  decimals: number;
  key: string;
}

const MB: SizeUnit = { divisor: ONE_MB, decimals: 1, key: 'common.size.MB' };
const KB: SizeUnit = { divisor: ONE_KB, decimals: 1, key: 'common.size.kB' };
const B: SizeUnit = { divisor: 1, decimals: 0, key: 'common.size.B' };

function unitOf(size: number): SizeUnit {
  if (size > ONE_MB) {
    return MB;
  }
  return size > ONE_KB ? KB : B;
}

/**
 * Pipe used to display a file size in bytes in the appropriate unit of display.
 * Several sizes (e.g. a minimum, a current and a maximum) are displayed in the unit of the largest one, written once:
 * `38.3 / 69.9 / 403.2 MB`. A size too small to show in that unit (it would read 0.0) keeps its own unit:
 * `10.0 kB / 22.6 / 23.4 MB`.
 */
@Pipe({
  name: 'fileSize',
  pure: false
})
export class FileSizePipe implements PipeTransform {
  private readonly translateService = inject(TranslateService);

  // Accepts a string as well as a number so callers with a loosely-typed source (e.g. explore
  // metadata, which is a generic string | number bag) don't need to cast before piping.
  transform(rawSize: number | string | ReadonlyArray<number>): string {
    const sizes = Array.isArray(rawSize) ? rawSize : [typeof rawSize === 'string' ? Number(rawSize) : (rawSize as number)];
    const shared = unitOf(Math.max(...sizes));
    const values = sizes.map(size => {
      const value = (size / shared.divisor).toFixed(shared.decimals);
      // a size rounded to 0 in the shared unit is shown in its own one
      if (size > 0 && Number(value) === 0) {
        const own = unitOf(size);
        return `${(size / own.divisor).toFixed(own.decimals)} ${this.translateService.instant(own.key)}`;
      }
      return value;
    });
    return `${values.join(' / ')} ${this.translateService.instant(shared.key)}`;
  }
}

import { t } from '../i18n/index.ts';
import type { StockState } from './stock.ts';

export function stockText(state: StockState): string {
  if (state.kind === 'sold_out') return t('product.soldOut');
  return state.kind === 'few' ? t('product.few', { left: state.left }) : t('product.inStock');
}

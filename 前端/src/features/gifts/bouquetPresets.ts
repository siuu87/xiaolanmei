import type { BouquetOrder } from './bouquetModel';

export interface BouquetPreset {
  id: string;
  name: string;
  desc: string;
  order: BouquetOrder;
}

export const BOUQUET_PRESETS: BouquetPreset[] = [
  {
    id: 'soft',
    name: '温柔混搭',
    desc: '烟粉玫瑰 + 雾蓝勿忘我，最不容易出错的一束',
    order: {
      flowers: [
        { type: 'rose', color: 1, count: 3 },
        { type: 'forgetmenot', color: 1, count: 3 },
        { type: 'hyacinth', color: 1, count: 2 },
      ],
      wrap: 2,
      ribbon: 1,
      card: { shape: 'heart', color: 2 },
    },
  },
  {
    id: 'sunny',
    name: '明目张胆',
    desc: '向日葵站中间，剩下几支奶黄配着',
    order: {
      flowers: [
        { type: 'sunflower', color: 1, count: 2 },
        { type: 'rose', color: 5, count: 3 },
        { type: 'forgetmenot', color: 4, count: 3 },
      ],
      wrap: 1,
      ribbon: 4,
      card: { shape: 'square', color: 3 },
    },
  },
  {
    id: 'mist',
    name: '雾蓝勿忘我',
    desc: '小小一束，全是蓝紫，适合说不出口的话',
    order: {
      flowers: [
        { type: 'forgetmenot', color: 1, count: 4 },
        { type: 'hyacinth', color: 3, count: 3 },
        { type: 'rose', color: 3, count: 2 },
      ],
      wrap: 5,
      ribbon: 3,
      card: { shape: 'round', color: 4 },
    },
  },
  {
    id: 'full',
    name: '满满当当',
    desc: '两球绣球压场，塞满一整束',
    order: {
      flowers: [
        { type: 'hydrangea', color: 1, count: 2 },
        { type: 'rose', color: 2, count: 4 },
        { type: 'forgetmenot', color: 2, count: 2 },
      ],
      wrap: 3,
      ribbon: 6,
      card: { shape: 'heart', color: 1 },
    },
  },
];

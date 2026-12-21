import { request } from './conversations';

export interface WeatherNow {
  city: string;
  temp: number | null;
  feels: number | null;
  desc: string;
  windKmph: number | null;
  windDir: string;
  humidity: number | null;
  updatedAt: number;
}

// R10：天气只用于首页小组件，最多等 6 秒；超时后由组件降级为「暂不可用」并提供重试
export const WEATHER_TIMEOUT_MS = 6_000;
export const getWeather = () =>
  request<WeatherNow>('/api/weather', undefined, { timeoutMs: WEATHER_TIMEOUT_MS, label: '读取天气' });

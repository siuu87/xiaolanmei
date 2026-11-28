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

export const getWeather = () => request<WeatherNow>('/api/weather');

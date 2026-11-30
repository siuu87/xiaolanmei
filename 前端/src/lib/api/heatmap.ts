import { request } from './conversations';

export interface HeatmapDay {
  date: string;
  count: number;
}

export interface ChatHeatmapData {
  days: HeatmapDay[];
  total: number;
  max: number;
  start: string | null;
}

export const getChatHeatmap = (days = 182) => request<ChatHeatmapData>(`/api/chat/heatmap?days=${days}`);

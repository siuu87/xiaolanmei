/**
 * 统一的「返回上一级」语义（2026-11-24 用户定：所有页面都按点击进来的方向原路返回）。
 *
 * 有应用内历史（location.key 非 'default'）就 navigate(-1)，和手机系统侧滑返回手势
 * 走的是同一条历史栈，行为一致；只有深链直接打开（会话里第一条历史，没有来路）
 * 才用 fallback 兜底，默认回聊天底座 /chat。
 *
 * 用法：在组件里 `const back = useBack(fallback?);` 然后 `onClick={back}`。
 */
import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

export function useBack(fallback?: string): () => void {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(() => {
    // 有上一条应用内历史就原路返回；深链直达（没来路）才用兜底
    if (location.key && location.key !== 'default') navigate(-1);
    else navigate(fallback || '/chat');
  }, [navigate, location.key, fallback]);
}

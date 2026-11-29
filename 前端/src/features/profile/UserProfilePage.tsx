import { ArrowLeft } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { UserProfileEditor } from './UserProfileEditor';

/** 观察手记独立页（入口也收在「我的资料」抽屉里） */
export function UserProfilePage() {
  const goBack = useBack();
  return (
    <div className="min-h-full bg-[#06141c] px-4 py-6 text-[#e7f3f5]">
      <div className="mx-auto w-full max-w-2xl">
        <header className="mb-5 flex items-center gap-2">
          <button
            type="button"
            onClick={goBack}
            aria-label="返回"
            className="flex h-8 w-8 items-center justify-center rounded-full text-cyan-100/60 hover:bg-cyan-300/10"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] tracking-[0.3em] text-cyan-200/40">USER PROFILE</p>
            <h1 className="font-serif text-xl font-semibold">观察手记</h1>
          </div>
        </header>
        <UserProfileEditor />
      </div>
    </div>
  );
}

import { ArrowLeft } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { UserProfileEditor } from './UserProfileEditor';

/** 观察手记独立页（入口也收在「我的资料」抽屉里） */
export function UserProfilePage() {
  const goBack = useBack();
  return (
    <div className="min-h-full bg-page-bg px-4 py-6 text-foreground">
      <div className="mx-auto w-full max-w-2xl">
      <header className="rail-inset rail-inset-2xl mb-5 flex items-center gap-2">
          <button
            type="button"
            onClick={goBack}
            aria-label="返回"
            className="icon-btn h-8 w-8"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="eyebrow text-[10px]">USER PROFILE</p>
            <h1 className="display text-xl font-medium">观察手记</h1>
          </div>
        </header>
        <UserProfileEditor />
      </div>
    </div>
  );
}

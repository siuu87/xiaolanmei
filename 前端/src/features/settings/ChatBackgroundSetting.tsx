import { ImagePlus, Trash2 } from 'lucide-react';
import { useProfileStore } from '@/stores/profileStore';
import { useCroppedUploader } from '@/components/ImageCrop';
import { IOSSettingItem } from '@/components/ios/IOSSettingItem';

/** 设置 → 外观 → 聊天背景：选图、裁剪、应用到聊天页。 */
export function ChatBackgroundSetting() {
  const background = useProfileStore((s) => s.chatBackground);
  const setBackground = useProfileStore((s) => s.setChatBackground);
  const uploader = useCroppedUploader({
    aspect: 9 / 16,
    outputWidth: 1080,
    outputHeight: 1920,
    title: '裁剪聊天背景',
    onUploaded: setBackground,
  });

  return (
    <>
      <IOSSettingItem
        icon={<ImagePlus className="h-4 w-4" />}
        iconBg="bg-violet-400"
        title="聊天背景"
        subtitle={background ? '已设置自定义背景图' : '给聊天换一张底图，支持裁剪'}
        value={background ? '更换' : '未设置'}
        showChevron
        onClick={uploader.trigger}
        trailing={
          background ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setBackground('');
              }}
              aria-label="移除聊天背景"
              className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:bg-black/5 dark:hover:bg-white/10"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ) : undefined
        }
      />
      {uploader.busy && (
        <p className="px-4 py-2 text-[11px] text-muted-foreground">正在上传背景…</p>
      )}
      {uploader.err && (
        <p className="px-4 py-2 text-[11px] text-destructive">背景上传失败：{uploader.err}</p>
      )}
      {uploader.input}
      {uploader.dialog}
    </>
  );
}

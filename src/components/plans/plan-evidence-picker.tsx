"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Camera, FileText, ImageIcon, Loader2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDocumentReader } from "@/components/forms/use-document-reader";
import { isShrinkableImage, shrinkImageForUpload } from "@/lib/image-resize";
import { ocrSkipMessage } from "@/lib/ocr-skip";
import type { OcrResult } from "@/lib/ocr/types";
import {
  ALLOWED_MIME_TYPES,
  MAX_FILE_SIZE,
  formatFileSize,
  type FileWithPreview,
} from "@/lib/validations/expense-form";
import {
  PLAN_EVIDENCE_DEFAULT_TYPE,
  PLAN_EVIDENCE_TYPE_OPTIONS,
  planEvidenceTypeLabel,
} from "@/lib/plans/evidence-ui";

// ---------------------------------------------------------------------------
// 계획 서류 고르기. 사진·PDF 를 고르고 파일마다 종류(견적서·청구서·계약서·영수증·기타)를 정한다.
// onDocumentRead 를 넘기면 입금요청 폼과 같은 읽기(OCR)를 뒤에서 돌려 결과를 알려 준다(칸을 채울지는 부모가 정한다).
// 올리기는 이 컴포넌트가 하지 않는다 — 부모가 files 를 들고 있다가 올린다.
// ---------------------------------------------------------------------------

function newId(): string {
  return Math.random().toString(36).substring(2, 11);
}

interface PlanEvidencePickerProps {
  files: FileWithPreview[];
  onFilesChange: (files: FileWithPreview[]) => void;
  /** 더 고를 수 있는 개수의 상한(이미 올라간 서류를 뺀 값) */
  maxFiles: number;
  /** 넘기면 고른 파일을 뒤에서 읽는다(OCR) */
  onDocumentRead?: (fileId: string, result: OcrResult) => void;
  onReadingCountChange?: (count: number) => void;
  disabled?: boolean;
}

export function PlanEvidencePicker({
  files,
  onFilesChange,
  maxFiles,
  onDocumentRead,
  onReadingCountChange,
  disabled = false,
}: PlanEvidencePickerProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const filesRef = useRef(files);
  useLayoutEffect(() => {
    filesRef.current = files;
  }, [files]);
  const { read, readingCount, skipped, clearSkipped } = useDocumentReader({
    filesRef,
    onFilesChange,
    onDocumentRead,
    fillDocumentType: false,
  });
  useEffect(() => {
    onReadingCountChange?.(readingCount);
  }, [readingCount, onReadingCountChange]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      filesRef.current.forEach((f) => {
        if (f.preview) URL.revokeObjectURL(f.preview);
      });
    };
  }, []);

  const addFiles = useCallback(
    async (picked: File[]) => {
      if (busyRef.current || picked.length === 0) return;
      setError(null);
      if (filesRef.current.length + picked.length > maxFiles) {
        setError(`서류는 ${maxFiles}개까지 더 올릴 수 있어요.`);
        return;
      }
      busyRef.current = true;
      if (picked.some(isShrinkableImage)) setBusy(true);
      try {
        // 폰 메모리를 아끼려고 한 장씩 줄인다
        const shrunk: File[] = [];
        for (const f of picked) shrunk.push(await shrinkImageForUpload(f));
        if (!mountedRef.current) return;
        const added: FileWithPreview[] = [];
        for (const file of shrunk) {
          if (!ALLOWED_MIME_TYPES.includes(file.type as (typeof ALLOWED_MIME_TYPES)[number])) {
            setError(`"${file.name}": 사진(JPG·PNG·WEBP·HEIC) 또는 PDF 만 올릴 수 있어요.`);
            return;
          }
          if (file.size > MAX_FILE_SIZE) {
            setError(`"${file.name}": 파일 하나는 10MB 까지예요.`);
            return;
          }
          added.push({ id: newId(), file, preview: null, documentType: PLAN_EVIDENCE_DEFAULT_TYPE });
        }
        for (const f of added) {
          if (f.file.type.startsWith("image/")) f.preview = URL.createObjectURL(f.file);
        }
        const updated = [...filesRef.current, ...added];
        filesRef.current = updated;
        onFilesChange(updated);
        read(added);
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [maxFiles, onFilesChange, read],
  );

  const removeFile = useCallback(
    (id: string) => {
      clearSkipped(id);
      const target = filesRef.current.find((f) => f.id === id);
      if (target?.preview) URL.revokeObjectURL(target.preview);
      const updated = filesRef.current.filter((f) => f.id !== id);
      filesRef.current = updated;
      onFilesChange(updated);
      setError(null);
    },
    [clearSkipped, onFilesChange],
  );

  const changeType = useCallback(
    (id: string, documentType: string) => {
      const updated = filesRef.current.map((f) => (f.id === id ? { ...f, documentType } : f));
      filesRef.current = updated;
      onFilesChange(updated);
    },
    [onFilesChange],
  );

  const onSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files ?? []);
    e.target.value = "";
    void addFiles(selected);
  };

  const full = files.length >= maxFiles;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11"
          disabled={disabled || busy || full}
          onClick={() => fileInputRef.current?.click()}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Upload className="size-3.5" aria-hidden="true" />}
          {busy ? "사진 줄이는 중…" : "파일 선택"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11"
          disabled={disabled || busy || full}
          onClick={() => cameraInputRef.current?.click()}
        >
          <Camera className="size-3.5" aria-hidden="true" />
          카메라 촬영
        </Button>
      </div>
      <p className="text-caption2 text-[var(--apple-secondary-label)] break-keep">
        사진(JPG·PNG·WEBP·HEIC) 또는 PDF · 한 개 10MB까지
      </p>

      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf"
        multiple
        onChange={onSelect}
        aria-hidden="true"
        tabIndex={-1}
      />
      <input
        ref={cameraInputRef}
        type="file"
        className="hidden"
        accept="image/*"
        capture="environment"
        onChange={onSelect}
        aria-hidden="true"
        tabIndex={-1}
      />

      {error && (
        <p role="alert" className="text-caption1 text-[var(--apple-red)] break-keep">
          {error}
        </p>
      )}

      {files.length > 0 && (
        <ul className="flex flex-col gap-2">
          {files.map((item) => {
            const isImage = item.file.type.startsWith("image/");
            const reason = onDocumentRead ? skipped[item.id] : undefined;
            const type = item.documentType ?? PLAN_EVIDENCE_DEFAULT_TYPE;
            return (
              <li
                key={item.id}
                className="flex items-center gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg-subtle)] p-2"
              >
                <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--glass-border)] bg-background">
                  {isImage && item.preview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.preview} alt="" className="size-full object-cover" />
                  ) : isImage ? (
                    <ImageIcon className="size-5 text-muted-foreground" aria-hidden="true" />
                  ) : (
                    <FileText className="size-5 text-[var(--apple-red)]" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-footnote font-medium text-[var(--apple-label)]">{item.file.name}</p>
                  <p className="text-caption2 text-[var(--apple-secondary-label)]">
                    {formatFileSize(item.file.size)}
                    {reason ? ` · ${ocrSkipMessage(reason)}` : ""}
                  </p>
                </div>
                <Select value={type} onValueChange={(v) => v && changeType(item.id, String(v))} disabled={disabled}>
                  <SelectTrigger className="w-[92px] shrink-0 text-xs data-[size=default]:h-11" aria-label={`${item.file.name} 서류 종류`}>
                    <SelectValue>{planEvidenceTypeLabel(type)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {PLAN_EVIDENCE_TYPE_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0 text-muted-foreground hover:text-destructive"
                  disabled={disabled}
                  onClick={() => removeFile(item.id)}
                  aria-label={`${item.file.name} 빼기`}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {readingCount > 0 && (
        <p role="status" className="inline-flex items-center gap-1 text-caption1 text-[var(--apple-blue)]">
          <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          서류 읽는 중 {readingCount}개
        </p>
      )}
    </div>
  );
}

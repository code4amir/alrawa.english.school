import React, { useEffect, useState } from 'react';
import { useSchoolStore } from '../store';
import { toast } from './Toast';
import { X, Trash2, Settings, GraduationCap, GripVertical } from 'lucide-react';
import DeleteConfirmModal from './DeleteConfirmModal';

const classIcon = () => <GraduationCap size={20} />;

interface Props {
  open: boolean;
  onClose: () => void;
}

const ClassManagerModal: React.FC<Props> = ({ open, onClose }) => {
  const { classes, createClass, deleteClass, reorderClasses } = useSchoolStore();
  const [newName, setNewName] = useState('');
  const [loading, setLoading] = useState(false);

  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleteName, setDeleteName] = useState('');

  const [ordered, setOrdered] = useState<typeof classes>([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);

  useEffect(() => {
    setOrdered([...classes].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name)));
  }, [classes]);

  if (!open) return null;

  const handleAdd = async () => {
    const name = newName.trim();
    if (!name) return;
    if (classes.some((c) => c.name === name)) return toast('Class already exists', 'error');
    setLoading(true);
    try {
      await createClass(name);
      setNewName('');
    } catch (e: any) {
      toast(e.response?.data?.error || 'Error', 'error');
    }
    setLoading(false);
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    await deleteClass(deleteId);
    setDeleteId(null);
  };

  const handleDragStart = (index: number, e: React.DragEvent<HTMLLIElement>) => {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleDragOver = (index: number, e: React.DragEvent<HTMLLIElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (overIndex !== index) setOverIndex(index);
  };

  const handleDrop = async (targetIndex: number, e: React.DragEvent<HTMLLIElement>) => {
    e.preventDefault();
    const fromIndex = dragIndex;
    setDragIndex(null);
    setOverIndex(null);
    if (fromIndex === null || fromIndex === targetIndex) return;

    const prev = ordered;
    const next = [...ordered];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(targetIndex, 0, moved);
    setOrdered(next);

    setSavingOrder(true);
    try {
      await reorderClasses(next.map((c) => c.id));
    } catch (err: any) {
      setOrdered(prev);
      toast(err?.response?.data?.error || 'Failed to reorder classes', 'error');
    }
    setSavingOrder(false);
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className="bg-white rounded-2xl shadow-xl max-w-md w-full"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-school-border">
          <h3 className="font-serif text-lg text-school-primary flex items-center gap-1.5"><Settings size={16} /> Manage Classes</h3>
          <button type="button" onClick={onClose} className="p-1 hover:bg-school-paper rounded-full" aria-label="Close"><X size={20} /></button>
        </div>
        <div className="p-4">
          <div className="flex gap-2 mb-4">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
              placeholder="e.g. Class Six, Pre-KG"
              className="flex-1 px-3 py-2 border border-school-border rounded-xl text-sm focus:outline-none focus:border-school-accent"
              maxLength={40}
            />
            <button
              type="button"
              onClick={handleAdd}
              disabled={loading}
              className="px-4 py-2 bg-school-primary text-white rounded-xl text-sm font-bold hover:opacity-90 disabled:opacity-50"
            >
              + Add
            </button>
          </div>

          <ul className="space-y-2 max-h-64 overflow-y-auto">
            {ordered.map((cls, i) => {
              const isDragging = dragIndex === i;
              const isDropTarget = overIndex === i && dragIndex !== null && dragIndex !== i;
              return (
                <li
                  key={cls.id}
                  draggable={!savingOrder}
                  onDragStart={(e) => handleDragStart(i, e)}
                  onDragOver={(e) => handleDragOver(i, e)}
                  onDragLeave={() => { if (overIndex === i) setOverIndex(null); }}
                  onDrop={(e) => handleDrop(i, e)}
                  onDragEnd={handleDragEnd}
                  className={`flex items-center gap-3 p-2 bg-school-paper rounded-xl select-none transition-all ${
                    savingOrder ? 'cursor-wait' : 'cursor-grab active:cursor-grabbing'
                  } ${isDragging ? 'opacity-40' : ''} ${
                    isDropTarget ? 'ring-2 ring-school-accent bg-school-accent/5' : ''
                  }`}
                >
                  <GripVertical size={16} className="text-school-muted shrink-0" aria-hidden="true" />
                  <span>{classIcon()}</span>
                  <span className="flex-1 text-sm font-medium">{cls.name}</span>
                  <button
                    type="button"
                    onClick={() => { setDeleteId(cls.id); setDeleteName(cls.name); }}
                    className="p-1 hover:bg-red-100 text-red-500 rounded"
                    aria-label={`Delete ${cls.name}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              );
            })}
          </ul>

          <p className="text-[11px] text-school-muted mt-3 flex items-center gap-1">
            <GripVertical size={12} /> Drag and drop to reorder · Changes saved automatically
          </p>
        </div>
      </div>
      <DeleteConfirmModal open={!!deleteId} title="Delete Class" message={`Delete "${deleteName}"? This cannot be undone.`} onConfirm={handleDelete} onCancel={() => setDeleteId(null)} />
    </div>
  );
};

export default ClassManagerModal;

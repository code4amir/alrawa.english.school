import { useEffect, useState } from 'react';
import { api } from '../store';
import { toast } from './Toast';

interface StudentOption {
  id: string;
  name: string;
  className: string;
}

interface StudentSelectorProps {
  onSelect: (id: string) => void;
  title?: string;
}

export default function StudentSelector({ onSelect, title = 'Select a student' }: StudentSelectorProps) {
  const [students, setStudents] = useState<StudentOption[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get('/parents/my-students/')
      .then((res) => setStudents(res.data))
      .catch(() => toast('Failed to load students', 'error'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-3">
      <h2 className="font-serif text-lg text-school-primary">{title}</h2>
      {loading ? (
        <div className="text-school-muted">Loading...</div>
      ) : (
        students.map((s) => (
          <button
            key={s.id}
            onClick={() => onSelect(s.id)}
            className="w-full bg-white rounded-xl border border-school-border p-4 text-left card-shadow hover:shadow-md transition-shadow"
          >
            <p className="font-bold text-school-primary">{s.name}</p>
            <p className="text-xs text-school-muted">{s.className}</p>
          </button>
        ))
      )}
    </div>
  );
}

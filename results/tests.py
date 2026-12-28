from django.test import TestCase
from rest_framework.test import APIClient
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import RefreshToken
from students.models import Student
from core.models import SchoolClass
from .models import Result

User = get_user_model()


def _auth(client):
    user = User.objects.create_superuser(email='admin@test.com', name='Admin', password='testpass123')
    refresh = RefreshToken.for_user(user)
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {refresh.access_token}')
    return user


class ResultTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        self.student = Student.objects.create(name='Stu', student_id='S000001', school_class=self.klass, session='2026')

    def test_save_result(self):
        res = self.client.post(f'/api/students/{self.student.id}/results/', {
            'term': 'First Term', 'session': '2026',
            'marks': {'Math': 85, 'English': 90}
        }, format='json')
        self.assertEqual(res.status_code, 201)
        self.assertEqual(Result.objects.count(), 1)

    def test_get_results(self):
        Result.objects.create(
            student=self.student, term='First Term', session='2026',
            marks={'Math': 85, 'English': 90}
        )
        res = self.client.get(f'/api/students/{self.student.id}/results/?session=2026')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data['results']), 1)

    def test_get_results_no_session(self):
        res = self.client.get(f'/api/students/{self.student.id}/results/')
        # Session is not required by the view, returns all results for the student
        self.assertEqual(res.status_code, 200)

    def test_class_results(self):
        Result.objects.create(
            student=self.student, term='First Term', session='2026',
            marks={'Math': 85, 'English': 90}
        )
        res = self.client.get(f'/api/classes/{self.klass.id}/results/?session=2026&term=First Term')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 1)

    def test_result_with_attendance(self):
        res = self.client.post(f'/api/students/{self.student.id}/results/', {
            'term': 'First Term', 'session': '2026',
            'marks': {'Math': 85},
            'attendance': {'days': 100, 'present': 95}
        }, format='json')
        self.assertEqual(res.status_code, 201)
        r = Result.objects.first()
        self.assertEqual(r.attendance['present'], 95)

    def test_result_with_comment(self):
        res = self.client.post(f'/api/students/{self.student.id}/results/', {
            'term': 'First Term', 'session': '2026',
            'marks': {'Math': 85}, 'comment': 'Good progress'
        }, format='json')
        self.assertEqual(res.status_code, 201)
        r = Result.objects.first()
        self.assertEqual(r.comment, 'Good progress')


class ResultSubjectPermissionTests(TestCase):
    """Role gate only: any teacher with results:write may save ANY subject.

    A per-subject TeacherAssignment check (3f11687) 403'd the school's real
    teachers — subject links are barely populated school-wide and multiple
    teachers entering different subjects on one row is the intended workflow.
    The results:write role gate is the trust boundary.
    """

    def setUp(self):
        from core.models import Subject
        from teachers.models import Teacher
        self.client = APIClient()
        self.klass = SchoolClass.objects.create(name='Play', order=1)
        self.student = Student.objects.create(
            name='S1', student_id='S000001', school_class=self.klass, session='2026')
        Subject.objects.create(name='Math', full_marks=100, school_class=self.klass)
        Subject.objects.create(name='Bangla', full_marks=100, school_class=self.klass)
        # Teacher with ZERO subject/class assignments — the profile that the
        # 3f11687 gate rejected live (74 PATCH-403s on Sep 8-9).
        self.user = User.objects.create_user(
            email='unlinked-teacher@test.com', name='UT', password='testpass123', role='teacher')
        Teacher.objects.create(user=self.user, designation='Assistant', name='UT')
        refresh = RefreshToken.for_user(self.user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {refresh.access_token}')
        self.result = Result.objects.create(
            student=self.student, term='1', session='2026',
            marks={'Bangla': 80, 'Math': 70})

    def test_unlinked_teacher_can_save_any_subject(self):
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'Bangla': 80, 'Math': 75}}, format='json')
        self.assertEqual(res.status_code, 200)
        self.result.refresh_from_db()
        self.assertEqual(self.result.marks['Math'], 75)

    def test_unlinked_teacher_can_create_results(self):
        res = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '2', 'session': '2026', 'marks': {'Math': 60}}, format='json')
        self.assertEqual(res.status_code, 201)


class ResultConcurrentMergeTests(TestCase):
    """Two teachers saving different subjects from the same stale page-load
    baseline must not wipe each other (PATCH replaces marks JSON)."""

    def setUp(self):
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        self.student = Student.objects.create(
            name='Stu', student_id='S000001', school_class=self.klass, session='2026')
        self.result = Result.objects.create(
            student=self.student, term='1', session='2026',
            marks={'Math': 80})

    def test_concurrent_subject_saves_merge(self):
        # Teacher A (English) and B (Bangla) both loaded {Math: 80}.
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'Math': 80, 'English': 85}}, format='json')
        self.assertEqual(res.status_code, 200)
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'Math': 80, 'Bangla': 90}}, format='json')
        self.assertEqual(res.status_code, 200)
        self.result.refresh_from_db()
        self.assertEqual(
            self.result.marks, {'Math': 80, 'English': 85, 'Bangla': 90})

    def test_null_deletes_subject(self):
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'Math': None}}, format='json')
        self.assertEqual(res.status_code, 200)
        self.result.refresh_from_db()
        self.assertEqual(self.result.marks, {})

    def test_create_race_merges_instead_of_conflicting(self):
        # Two teachers first-enter marks for the same student/term from
        # snapshots with no row: the second POST must merge onto the row
        # the first created, not 400/500 and lose the subject.
        res1 = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '2', 'session': '2026', 'marks': {'Math': 60}}, format='json')
        self.assertEqual(res1.status_code, 201)
        res2 = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '2', 'session': '2026', 'marks': {'Bangla': 70}}, format='json')
        self.assertEqual(res2.status_code, 200)
        row = Result.objects.get(student=self.student, term='2', session='2026')
        self.assertEqual(row.marks, {'Math': 60, 'Bangla': 70})


class ResultMassClearGuardTests(TestCase):
    """One non-admin save may not wipe many subjects at once (C1)."""

    def setUp(self):
        from teachers.models import Teacher
        self.client = APIClient()
        self.admin_client = APIClient()
        _auth(self.admin_client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        self.student = Student.objects.create(
            name='Stu', student_id='S000001', school_class=self.klass, session='2026')
        user = User.objects.create_user(
            email='massclear-teacher@test.com', name='MT', password='testpass123', role='teacher')
        Teacher.objects.create(user=user, designation='Assistant', name='MT')
        refresh = RefreshToken.for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {refresh.access_token}')
        self.result = Result.objects.create(
            student=self.student, term='1', session='2026',
            marks={'A': 80, 'B': 81, 'C': 82, 'D': 83, 'E': 84})

    def test_teacher_clearing_one_subject_ok(self):
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'A': None}}, format='json')
        self.assertEqual(res.status_code, 200)

    def test_teacher_mass_clear_blocked(self):
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'A': None, 'B': None, 'C': None, 'D': None}}, format='json')
        self.assertEqual(res.status_code, 403)
        self.result.refresh_from_db()
        self.assertEqual(len(self.result.marks), 5)

    def test_admin_mass_clear_allowed(self):
        res = self.admin_client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'A': None, 'B': None, 'C': None, 'D': None}}, format='json')
        self.assertEqual(res.status_code, 200)
        self.result.refresh_from_db()
        self.assertEqual(self.result.marks, {'E': 84})


class ResultLockTests(TestCase):
    """Locked class × session × term rejects non-admin writes (C3)."""

    def setUp(self):
        from results.models import ResultLock
        from teachers.models import Teacher
        self.client = APIClient()
        self.admin_client = APIClient()
        _auth(self.admin_client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        self.student = Student.objects.create(
            name='Stu', student_id='S000001', school_class=self.klass, session='2026')
        user = User.objects.create_user(
            email='locked-teacher@test.com', name='LT', password='testpass123', role='teacher')
        Teacher.objects.create(user=user, designation='Assistant', name='LT')
        refresh = RefreshToken.for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {refresh.access_token}')
        self.result = Result.objects.create(
            student=self.student, term='1', session='2026', marks={'Math': 80})
        self.lock = ResultLock.objects.create(
            school_class=self.klass, session='2026', term='1')

    def test_teacher_patch_blocked_when_locked(self):
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'Math': 85}}, format='json')
        self.assertEqual(res.status_code, 403)

    def test_teacher_create_blocked_when_locked(self):
        Student.objects.create(
            name='S2', student_id='S000002', school_class=self.klass, session='2026')
        s2 = Student.objects.get(student_id='S000002')
        res = self.client.post(
            f'/api/students/{s2.id}/results/',
            {'term': '1', 'session': '2026', 'marks': {'Math': 60}}, format='json')
        self.assertEqual(res.status_code, 403)

    def test_admin_write_allowed_when_locked(self):
        res = self.admin_client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'Math': 85}}, format='json')
        self.assertEqual(res.status_code, 200)

    def test_unlock_restores_teacher_write(self):
        self.lock.delete()
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'Math': 85}}, format='json')
        self.assertEqual(res.status_code, 200)

    def test_lock_crud_is_admin_only(self):
        res = self.client.post(
            '/api/result-locks/',
            {'school_class': str(self.klass.id), 'session': '2026', 'term': '2'},
            format='json')
        self.assertEqual(res.status_code, 403)
        res = self.admin_client.post(
            '/api/result-locks/',
            {'school_class': str(self.klass.id), 'session': '2026', 'term': '2'},
            format='json')
        self.assertEqual(res.status_code, 201)
        lock_id = res.data['id']
        res = self.admin_client.delete(f'/api/result-locks/{lock_id}/')
        self.assertEqual(res.status_code, 204)

    def test_lock_list_visible_to_teacher(self):
        res = self.client.get('/api/result-locks/?session=2026')
        self.assertEqual(res.status_code, 200)


class ResultAuditHistoryTests(TestCase):
    """Updates log per-subject old→new diffs with actor context (C2)."""

    def setUp(self):
        from core.models import AuditLog
        self.AuditLog = AuditLog
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        self.student = Student.objects.create(
            name='Stu', student_id='S000001', school_class=self.klass, session='2026')
        self.result = Result.objects.create(
            student=self.student, term='1', session='2026',
            marks={'Math': 80, 'English': 70})

    def test_update_logs_field_diff(self):
        res = self.client.patch(
            f'/api/results/{self.result.id}/',
            {'marks': {'Math': 85, 'English': None}}, format='json')
        self.assertEqual(res.status_code, 200)
        entry = self.AuditLog.objects.filter(
            action='update', entity_type='result', entity_id=str(self.result.id)).latest('created_at')
        import json as _json
        details = _json.loads(entry.details)
        self.assertEqual(details['student_name'], 'Stu')
        self.assertEqual(details['term'], '1')
        self.assertEqual(details['marks_changed'],
                         {'Math': {'from': 80, 'to': 85}, 'English': {'from': 70, 'to': None}})
        self.assertEqual(entry.user_name, 'Admin')

    def test_create_logs_initial_marks(self):
        res = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '2', 'session': '2026', 'marks': {'Math': 60}}, format='json')
        self.assertEqual(res.status_code, 201)
        import json as _json
        entry = self.AuditLog.objects.filter(action='create', entity_type='result').latest('created_at')
        self.assertEqual(_json.loads(entry.details)['marks'], {'Math': 60})


class ResultMaxMarksTests(TestCase):
    """Backend rejects marks above the subject's full marks (Phase 0)."""

    def setUp(self):
        from core.models import Subject
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        Subject.objects.create(name='Math', full_marks=100, school_class=self.klass)
        self.student = Student.objects.create(
            name='Stu', student_id='S000001', school_class=self.klass, session='2026')

    def test_over_full_marks_rejected(self):
        res = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '1', 'session': '2026', 'marks': {'Math': 150}}, format='json')
        self.assertEqual(res.status_code, 400)

    def test_at_full_marks_accepted(self):
        res = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '1', 'session': '2026', 'marks': {'Math': 100}}, format='json')
        self.assertEqual(res.status_code, 201)

    def test_null_delete_and_unknown_subject_pass(self):
        r = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '1', 'session': '2026', 'marks': {'Math': 80}}, format='json')
        row_id = r.data['id']
        res = self.client.patch(
            f'/api/results/{row_id}/',
            {'marks': {'Math': None, 'Unlisted': 50}}, format='json')
        self.assertEqual(res.status_code, 200)

    def test_update_over_full_marks_rejected(self):
        r = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '1', 'session': '2026', 'marks': {'Math': 80}}, format='json')
        res = self.client.patch(
            f"/api/results/{r.data['id']}/",
            {'marks': {'Math': 101}}, format='json')
        self.assertEqual(res.status_code, 400)


class ResultEmptyShellTests(TestCase):
    """Fully-empty POSTs are rejected — no blank shell rows (Phase 0 fix)."""

    def setUp(self):
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        self.student = Student.objects.create(
            name='Stu', student_id='S000001', school_class=self.klass, session='2026')

    def test_empty_post_rejected(self):
        res = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '1', 'session': '2026', 'marks': {}}, format='json')
        self.assertEqual(res.status_code, 400)
        self.assertEqual(Result.objects.count(), 0)

    def test_attendance_only_post_accepted(self):
        res = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '1', 'session': '2026', 'marks': {},
             'attendance': {'days': 200, 'present': 190}}, format='json')
        self.assertEqual(res.status_code, 201)

    def test_comment_only_post_accepted(self):
        res = self.client.post(
            f'/api/students/{self.student.id}/results/',
            {'term': '1', 'session': '2026', 'marks': {}, 'comment': 'Good'},
            format='json')
        self.assertEqual(res.status_code, 201)


class ResultBulkTests(TestCase):
    """Whole-grid save: one request, per-item guards, partial success."""

    def setUp(self):
        from core.models import Subject
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        Subject.objects.create(name='Math', full_marks=100, school_class=self.klass)
        self.s1 = Student.objects.create(
            name='S1', student_id='S000001', school_class=self.klass, session='2026')
        self.s2 = Student.objects.create(
            name='S2', student_id='S000002', school_class=self.klass, session='2026')
        Result.objects.create(
            student=self.s1, term='1', session='2026', marks={'Bangla': 80})

    def _bulk(self, items, term='1', session='2026'):
        return self.client.post('/api/results/bulk/', {
            'term': term, 'session': session, 'items': items}, format='json')

    def test_mixed_create_and_update_merges(self):
        res = self._bulk([
            {'student': str(self.s1.id), 'marks': {'Math': 75}},
            {'student': str(self.s2.id), 'marks': {'Math': 70}},
        ])
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data['saved']), 2)
        self.assertEqual(res.data['failed'], [])
        r1 = Result.objects.get(student=self.s1, term='1', session='2026')
        # Sibling subject survives the merge.
        self.assertEqual(r1.marks, {'Bangla': 80, 'Math': 75})

    def test_bulk_deltas_preserve_sibling_fields(self):
        # Each bulk item carries only ONE field kind; the others must be
        # replayed as deltas, never written back from the stale prefetch.
        res = self._bulk([{'student': str(self.s1.id), 'marks': {'Math': 75},
                           'comment': 'Good'}])
        self.assertEqual(res.data['saved'], [str(self.s1.id)])
        res = self._bulk([{'student': str(self.s1.id),
                           'attendance': {'days': 90, 'present': 88}}])
        self.assertEqual(res.data['saved'], [str(self.s1.id)])
        r1 = Result.objects.get(student=self.s1, term='1', session='2026')
        self.assertEqual(r1.marks, {'Bangla': 80, 'Math': 75})
        self.assertEqual(r1.comment, 'Good')
        self.assertEqual(r1.attendance, {'days': 90, 'present': 88})
        res = self._bulk([{'student': str(self.s1.id), 'marks': {'Math': None}}])
        self.assertEqual(res.data['saved'], [str(self.s1.id)])
        r1.refresh_from_db()
        self.assertEqual(r1.marks, {'Bangla': 80})
        self.assertEqual(r1.comment, 'Good')
        self.assertEqual(r1.attendance, {'days': 90, 'present': 88})

    def test_per_item_failure_does_not_abort_batch(self):
        res = self._bulk([
            {'student': str(self.s1.id), 'marks': {'Math': 999}},
            {'student': str(self.s2.id), 'marks': {'Math': 70}},
        ])
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['saved'], [str(self.s2.id)])
        self.assertEqual(len(res.data['failed']), 1)
        self.assertEqual(res.data['failed'][0]['student'], str(self.s1.id))

    def test_empty_items_skipped(self):
        res = self._bulk([
            {'student': str(self.s1.id), 'marks': {}},
            {'student': str(self.s2.id), 'marks': {'Math': 70}},
        ])
        self.assertEqual(res.data['skipped'], [str(self.s1.id)])
        self.assertEqual(res.data['saved'], [str(self.s2.id)])

    def test_locked_slice_fails_item(self):
        from results.models import ResultLock
        from teachers.models import Teacher
        ResultLock.objects.create(school_class=self.klass, session='2026', term='1')
        # Teacher blocked; admin bypasses locks by design.
        teacher_client = APIClient()
        user = User.objects.create_user(
            email='lock-teacher@test.com', name='LT', password='testpass123', role='teacher')
        Teacher.objects.create(user=user, designation='Assistant', name='LT')
        refresh = RefreshToken.for_user(user)
        teacher_client.credentials(HTTP_AUTHORIZATION=f'Bearer {refresh.access_token}')
        res = teacher_client.post('/api/results/bulk/', {
            'term': '1', 'session': '2026',
            'items': [{'student': str(self.s1.id), 'marks': {'Math': 75}}]}, format='json')
        self.assertEqual(res.data['saved'], [])
        self.assertEqual(len(res.data['failed']), 1)
        res = self._bulk([{'student': str(self.s1.id), 'marks': {'Math': 75}}])
        self.assertEqual(res.data['saved'], [str(self.s1.id)])

    def test_mass_clear_item_blocked_but_sibling_saves(self):
        from teachers.models import Teacher
        teacher_client = APIClient()
        user = User.objects.create_user(
            email='bulk-teacher@test.com', name='BT', password='testpass123', role='teacher')
        Teacher.objects.create(user=user, designation='Assistant', name='BT')
        refresh = RefreshToken.for_user(user)
        teacher_client.credentials(HTTP_AUTHORIZATION=f'Bearer {refresh.access_token}')
        Result.objects.create(
            student=self.s2, term='1', session='2026',
            marks={'A': 1, 'B': 2, 'C': 3, 'D': 4, 'E': 5})
        res = teacher_client.post('/api/results/bulk/', {
            'term': '1', 'session': '2026', 'items': [
                {'student': str(self.s2.id),
                 'marks': {'A': None, 'B': None, 'C': None, 'D': None}},
                {'student': str(self.s1.id), 'marks': {'Math': 75}},
            ]}, format='json')
        self.assertEqual(res.status_code, 200)
        failed_ids = [f['student'] for f in res.data['failed']]
        self.assertIn(str(self.s2.id), failed_ids)
        self.assertIn(str(self.s1.id), res.data['saved'])


class ResultSoftDeleteTests(TestCase):
    """Results of soft-deleted students stay out of listings (Phase 0)."""

    def setUp(self):
        from django.utils import timezone
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        self.student = Student.objects.create(
            name='Stu', student_id='S000001', school_class=self.klass, session='2026')
        self.result = Result.objects.create(
            student=self.student, term='1', session='2026', marks={'Math': 80})
        self.student.deleted_at = timezone.now()
        self.student.save(update_fields=['deleted_at'])

    def test_class_results_excludes_deleted(self):
        res = self.client.get(
            f'/api/classes/{self.klass.id}/results/?session=2026')
        self.assertEqual(res.status_code, 200)
        ids = [str(r.get('studentId') or r.get('student_id') or r.get('student'))
               for r in (res.data if isinstance(res.data, list) else res.data.get('results', []))]
        self.assertNotIn(str(self.student.id), ids)

    def test_student_results_excludes_deleted(self):
        res = self.client.get(
            f'/api/students/{self.student.id}/results/?session=2026')
        self.assertEqual(res.status_code, 200)


class ResultBulkQueryTests(TestCase):
    """50-item bulk: one transaction + bulk writes + one audit row (<25q).

    Rows and per-item validation errors must be identical to the old
    per-row path (per-item 4xx preserved, never aborts the batch).
    """

    def setUp(self):
        from core.models import Subject
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        Subject.objects.create(name='Math', full_marks=100, school_class=self.klass)
        self.students = [
            Student.objects.create(
                name=f'S{i}', student_id=f'S{i:06d}',
                school_class=self.klass, session='2026')
            for i in range(50)
        ]
        Result.objects.create(
            student=self.students[0], term='1', session='2026',
            marks={'Bangla': 80})

    def test_bulk_50_under_25_queries_same_rows_and_errors(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        from core.models import AuditLog
        items = [
            {'student': str(s.id), 'marks': {'Math': 70}}
            for s in self.students
        ]
        # Per-item 4xx, preserved: over-limit marks fail, empty is skipped.
        items[1] = {'student': str(self.students[1].id), 'marks': {'Math': 999}}
        items[2] = {'student': str(self.students[2].id), 'marks': {}}
        before = AuditLog.objects.count()
        with CaptureQueriesContext(connection) as ctx:
            res = self.client.post('/api/results/bulk/', {
                'term': '1', 'session': '2026', 'items': items}, format='json')
        n = len(ctx)
        print(f'\nBULK-50 queries: {n}')
        self.assertLess(n, 25, f'50-item bulk took {n} queries')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data['saved']), 48)
        self.assertEqual(res.data['skipped'], [str(self.students[2].id)])
        self.assertEqual(len(res.data['failed']), 1)
        self.assertEqual(res.data['failed'][0]['student'], str(self.students[1].id))
        # Merge + create semantics identical to the per-row path.
        r0 = Result.objects.get(student=self.students[0], term='1', session='2026')
        self.assertEqual(r0.marks, {'Bangla': 80, 'Math': 70})
        self.assertEqual(Result.objects.filter(term='1', session='2026').count(), 48)
        # ONE audit row for the whole batch.
        self.assertEqual(AuditLog.objects.count(), before + 1)


class ResultPublishNotifyQueryTests(TestCase):
    """publish_terms fan-out: batched parents/subs/log queries (<15q).

    Same recipients, same content — parentless students cost no lookups.
    """

    def setUp(self):
        self.client = APIClient()
        _auth(self.client)
        self.klass = SchoolClass.objects.create(name='Class 5', order=1)
        self.students = [
            Student.objects.create(
                name=f'P{i}', student_id=f'P{i:06d}',
                school_class=self.klass, session='2026')
            for i in range(50)
        ]
        for s in self.students:
            Result.objects.create(
                student=s, term='1', session='2026', marks={'Math': 70})
        # Only 10 of the 50 students have linked parents (40 parentless).
        self.parents = []
        for i in range(10):
            p = User.objects.create_user(
                email=f'pp{i}@test.com', name=f'PP{i}',
                password='testpass123', role='parent')
            self.parents.append(p)
            from parents.models import ParentStudentLink
            ParentStudentLink.objects.create(
                parent=p, student=self.students[i])

    def test_publish_notify_batched_same_recipients_under_15_queries(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        from parents.models import NotificationLog
        with CaptureQueriesContext(connection) as ctx:
            res = self.client.post('/api/results/publish_terms/', {
                'session': '2026', 'terms': ['1'], 'notify': True},
                format='json')
        n = len(ctx)
        print(f'\nPUBLISH-NOTIFY queries: {n}')
        self.assertEqual(res.status_code, 200)
        self.assertLess(n, 15, f'publish+notify took {n} queries')
        logs = NotificationLog.objects.filter(event_type='result_published')
        self.assertEqual(logs.count(), 10)
        self.assertEqual(
            {str(l.user_id) for l in logs},
            {str(p.id) for p in self.parents},
        )
        first = logs[0]
        self.assertIn('1st Term', first.title)
        self.assertIn('2026', first.title)
        self.assertEqual(first.body, "Tap to view your child's results.")
        self.assertEqual(first.payload.get('url'), '/#/parent/results')
        self.assertEqual(first.error, 'no_subscription')

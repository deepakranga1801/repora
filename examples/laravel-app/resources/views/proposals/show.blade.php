@extends('layouts.app')
@section('content')
<form method="POST" action="{{ route('payments.store', $proposal) }}">@csrf <button>Pay premium</button></form>
@endsection

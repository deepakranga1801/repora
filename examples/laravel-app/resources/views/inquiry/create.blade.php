@extends('layouts.app')
@section('content')
<form method="POST" action="{{ route('inquiry.store') }}">@csrf <input name="email"> <button>Request quotation</button></form>
@endsection
